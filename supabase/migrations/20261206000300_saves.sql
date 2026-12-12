-- Phase 6: cloud saves. One JSON document per player, product and slot, with a version
-- number so two devices cannot silently overwrite each other.

create table public.saves (
  user_id    uuid not null references auth.users (id) on delete cascade,
  product_id text not null references public.products (id) on delete cascade,
  slot       text not null default 'default' check (slot ~ '^[a-z0-9_-]{1,32}$'),
  data       jsonb not null check (octet_length(data::text) <= 1048576),
  version    integer not null default 1,
  device     text check (char_length(device) <= 100),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_id, slot)
);

alter table public.saves enable row level security;

create policy "users read their own saves"
  on public.saves for select to authenticated using ((select auth.uid()) = user_id);

create policy "users delete their own saves"
  on public.saves for delete to authenticated using ((select auth.uid()) = user_id);

revoke insert, update on public.saves from anon, authenticated;

-- Write a save. Pass the version you last loaded as p_expected_version; if another device
-- saved in between, this raises save_conflict and the game decides which copy to keep.
-- Pass null to overwrite unconditionally.
create function public.save_put(
  p_product text, p_slot text, p_data jsonb,
  p_expected_version integer default null, p_device text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_version integer;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  if not exists (select 1 from public.saves
                 where user_id = v_user and product_id = p_product and slot = p_slot)
     and (select count(*) from public.saves
          where user_id = v_user and product_id = p_product) >= 10 then
    raise exception 'too_many_slots' using errcode = 'P0001';
  end if;

  insert into public.saves as s (user_id, product_id, slot, data, device)
  values (v_user, p_product, p_slot, p_data, p_device)
  on conflict (user_id, product_id, slot) do update
    set data = excluded.data,
        device = excluded.device,
        version = s.version + 1,
        updated_at = now()
    where p_expected_version is null or s.version = p_expected_version
  returning s.version into v_version;

  if v_version is null then
    raise exception 'save_conflict' using errcode = 'P0001';
  end if;

  return v_version;
end;
$$;

revoke execute on function public.save_put(text, text, jsonb, integer, text) from public, anon;
grant execute on function public.save_put(text, text, jsonb, integer, text) to authenticated;
