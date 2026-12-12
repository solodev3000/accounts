-- Game tickets: how a player proves who they are to a game server without handing it
-- their account session. The game asks for a ticket as the signed-in player and gives it
-- to the server it is joining; the server redeems it once and learns only the account id.
-- A ticket is useless for anything else: it cannot read saves, spend currency or sign in.

create table public.game_tickets (
  ticket_hash text primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  product_id  text not null references public.products (id) on delete cascade,
  expires_at  timestamptz not null,
  used_at     timestamptz
);

create index game_tickets_user on public.game_tickets (user_id, product_id);

alter table public.game_tickets enable row level security;
revoke all on public.game_tickets from anon, authenticated;

-- Called by the game as the signed-in player. Returns a ticket good for two minutes.
-- Asking again cancels the player's earlier unused tickets for that product.
create function public.game_ticket_create(p_product text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user   uuid := auth.uid();
  v_ticket text;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if not exists (select 1 from public.products where id = p_product) then
    raise exception 'unknown_product' using errcode = 'P0001';
  end if;

  delete from public.game_tickets
  where (user_id = v_user and product_id = p_product)
     or expires_at < now() - interval '1 hour';

  v_ticket := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.game_tickets (ticket_hash, user_id, product_id, expires_at)
  values (encode(extensions.digest(v_ticket, 'sha256'), 'hex'), v_user, p_product,
          now() + interval '2 minutes');

  return v_ticket;
end;
$$;

revoke execute on function public.game_ticket_create(text) from public, anon;
grant execute on function public.game_ticket_create(text) to authenticated;

-- Called by a game server (it only has the public key). Works once per ticket and
-- returns who the ticket belongs to: { "user_id": uuid, "is_guest": boolean }.
create function public.game_ticket_redeem(p_ticket text, p_product text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row   public.game_tickets;
  v_guest boolean;
begin
  if p_ticket is null or p_ticket !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_game_ticket' using errcode = '28000';
  end if;

  select * into v_row
  from public.game_tickets
  where ticket_hash = encode(extensions.digest(p_ticket, 'sha256'), 'hex')
  for update;

  if not found or v_row.used_at is not null or v_row.expires_at < now()
     or v_row.product_id is distinct from p_product then
    raise exception 'invalid_game_ticket' using errcode = '28000';
  end if;

  update public.game_tickets set used_at = now() where ticket_hash = v_row.ticket_hash;

  select coalesce(u.is_anonymous, false) into v_guest from auth.users u where u.id = v_row.user_id;

  return jsonb_build_object('user_id', v_row.user_id, 'is_guest', coalesce(v_guest, false));
end;
$$;

revoke execute on function public.game_ticket_redeem(text, text) from public;
grant execute on function public.game_ticket_redeem(text, text) to anon, authenticated, service_role;
