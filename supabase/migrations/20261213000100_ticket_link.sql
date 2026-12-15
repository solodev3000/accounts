-- STAGED FOR REVIEW (2026-12-13). Not applied. To use it: read it, copy it to
-- W:\Accounts\supabase\migrations\ and deploy it the way the other migrations are deployed.
--
-- Tickets tied to the connection they travel over.
--
-- The game's connection to a server is private now (encrypted). That stops listening, but not
-- someone who sits between a player and the server and keeps one private connection to each. Every
-- private connection has a name (64 hex characters) that is the same at both of its ends and that
-- such a middleman cannot make equal on both sides.
--
-- So: the game says which connection it is on when it asks for a ticket, the server says which
-- connection the ticket arrived on when it redeems it, and a ticket made for another connection is
-- refused (ticket_for_another_link) and left unspent. This is the same idea as the address check in
-- 20261208000100, one step closer in.
--
-- Old and new together:
--   - a game or server older than this names no connection: nothing is compared, as before;
--   - a game or server newer than this, against a database without this file, gets "no such
--     function" and asks again without the connection (the packages do that by themselves).
-- The answers gain link_checked: true only when both sides named a connection and they matched.

-- The connection the ticket was made for. Null from builds older than this.
alter table public.game_tickets add column channel text;

-- A connection's name the way it is stored and compared: 64 lower-case hex characters, else null.
create function public.game_channel(p_channel text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when lower(btrim(p_channel)) ~ '^[0-9a-f]{64}$' then lower(btrim(p_channel)) end;
$$;

-- ---------------------------------------------------------------------------
-- Making a ticket: p_channel is new
-- ---------------------------------------------------------------------------

drop function public.game_ticket_create(text, text);

create function public.game_ticket_create(
  p_product text, p_server text default null, p_channel text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_server  text := public.game_address(p_server);
  v_channel text := public.game_channel(p_channel);
  v_ticket  text;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if not exists (select 1 from public.products where id = p_product) then
    raise exception 'unknown_product' using errcode = 'P0001';
  end if;
  if char_length(v_server) > 255 then
    raise exception 'bad_address' using errcode = '22023';
  end if;
  -- Something was given as the connection, and it isn't one
  if p_channel is not null and v_channel is null then
    raise exception 'bad_channel' using errcode = '22023';
  end if;

  delete from public.game_tickets
  where (user_id = v_user and product_id = p_product)
     or expires_at < now() - interval '1 hour';

  v_ticket := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.game_tickets (ticket_hash, user_id, product_id, expires_at, server, channel)
  values (encode(extensions.digest(v_ticket, 'sha256'), 'hex'), v_user, p_product,
          now() + interval '2 minutes', v_server, v_channel);

  return v_ticket;
end;
$$;

revoke execute on function public.game_ticket_create(text, text, text) from public, anon;
grant execute on function public.game_ticket_create(text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Redeeming a ticket: p_channel is new, and the answer says whether it was compared
-- ---------------------------------------------------------------------------

-- Same as before, plus: when the ticket was made for a connection and the server names one, the two
-- must be the same. If not, ticket_for_another_link is raised and the ticket is not spent (the
-- player's real connection, if it ever arrives, can still use it).
-- Returns { user_id, is_guest, link_checked }.
drop function public.game_ticket_redeem(text, text);

create function public.game_ticket_redeem(p_ticket text, p_product text, p_channel text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row     public.game_tickets;
  v_guest   boolean;
  v_channel text := public.game_channel(p_channel);
  v_checked boolean;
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

  v_checked := v_row.channel is not null and v_channel is not null;
  if v_checked and v_row.channel <> v_channel then
    raise exception 'ticket_for_another_link' using errcode = '28000';
  end if;

  update public.game_tickets set used_at = now() where ticket_hash = v_row.ticket_hash;

  select coalesce(u.is_anonymous, false) into v_guest from auth.users u where u.id = v_row.user_id;

  return jsonb_build_object(
    'user_id', v_row.user_id,
    'is_guest', coalesce(v_guest, false),
    'link_checked', v_checked);
end;
$$;

revoke execute on function public.game_ticket_redeem(text, text, text) from public;
grant execute on function public.game_ticket_redeem(text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- An official server letting a player in: p_channel is new, passed on to the redeem
-- ---------------------------------------------------------------------------

-- The body is 20261212000600's, unchanged but for two lines: the redeem is given p_channel, and the
-- answer carries link_checked.
drop function public.game_character_enter(text, text, text, boolean);

create function public.game_character_enter(
  p_server_key text, p_ticket text, p_product text, p_local boolean default false,
  p_channel text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server    uuid := public.game_server_of(p_server_key, p_product);
  v_addresses text[];
  v_checked   boolean;
  v_for       text;
  v_known     boolean;
  v_who       jsonb;
  v_user      uuid;
  v_row       public.game_characters;
  v_banned    boolean;
begin
  select s.addresses into v_addresses from public.game_servers s where s.id = v_server;
  v_checked := coalesce(array_length(v_addresses, 1), 0) > 0;

  if v_checked then
    select t.server, true into v_for, v_known
    from public.game_tickets t
    where t.ticket_hash = encode(extensions.digest(coalesce(p_ticket, ''), 'sha256'), 'hex');

    -- An unknown ticket is left for the redeem below to refuse
    if coalesce(v_known, false)
       and not coalesce(
         v_for = any (v_addresses)
         or (coalesce(p_local, false) and public.game_address_is_local(v_for)),
         false) then
      raise exception 'ticket_for_another_server' using errcode = '28000';
    end if;
  end if;

  v_who := public.game_ticket_redeem(p_ticket, p_product, p_channel);
  v_user := (v_who ->> 'user_id')::uuid;

  insert into public.game_characters (product_id, user_id)
  values (p_product, v_user)
  on conflict (product_id, user_id) do nothing;

  select * into v_row
  from public.game_characters
  where product_id = p_product and user_id = v_user
  for update;

  v_banned := v_row.banned and v_row.banned_until > now();

  if not v_banned then
    if v_row.held_by is not null and v_row.held_by <> v_server and v_row.held_until > now() then
      raise exception 'character_in_use' using errcode = 'P0001';
    end if;

    update public.game_characters
    set held_by = v_server, held_until = now() + interval '90 seconds'
    where product_id = p_product and user_id = v_user;
  end if;

  return jsonb_build_object(
    'user_id', v_user,
    'is_guest', (v_who ->> 'is_guest')::boolean,
    'player_number', v_row.player_number,
    'data', v_row.data,
    'version', v_row.version,
    'is_new', v_row.version = 0,
    'banned', v_banned,
    'banned_until', case when v_banned then v_row.banned_until end,
    'ban_reason', case when v_banned then v_row.ban_reason end,
    'address_checked', v_checked,
    'link_checked', coalesce((v_who ->> 'link_checked')::boolean, false));
end;
$$;

revoke execute on function public.game_character_enter(text, text, text, boolean, text) from public;
grant execute on function public.game_character_enter(text, text, text, boolean, text) to anon, authenticated, service_role;
