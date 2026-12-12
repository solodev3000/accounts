-- Website "Sign in through Steam" (OpenID 2.0).
--
-- Steam's reply carries a one-time nonce. The steam-web server function records each nonce
-- here after Steam confirms the reply, so the same reply cannot sign anyone in twice.
-- Replies older than five minutes are refused anyway, so old rows are dropped as new ones come.

create table public.steam_openid_nonces (
  nonce   text primary key check (length(nonce) <= 255),
  used_at timestamptz not null default now()
);

alter table public.steam_openid_nonces enable row level security;
revoke all on public.steam_openid_nonces from anon, authenticated;

-- True the first time a nonce is seen, false after that.
create function public.steam_openid_nonce_claim(p_nonce text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  if p_nonce is null or length(p_nonce) = 0 or length(p_nonce) > 255 then
    return false;
  end if;

  delete from public.steam_openid_nonces where used_at < now() - interval '1 hour';

  insert into public.steam_openid_nonces (nonce) values (p_nonce)
  on conflict (nonce) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

revoke execute on function public.steam_openid_nonce_claim(text) from public, anon, authenticated;
grant execute on function public.steam_openid_nonce_claim(text) to service_role;
