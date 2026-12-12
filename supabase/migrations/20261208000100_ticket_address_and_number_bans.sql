-- Two things for official game servers.
--
-- 1. Tickets are tied to the server they were made for. The game says which address it is
--    joining when it asks for a ticket, and an official server only takes tickets made for one of
--    its own addresses. So a dishonest third-party server that is handed a ticket cannot pass it
--    on to an official server and play as that player.
-- 2. A ban can be set by player number, so a server that has never seen the player can ban or
--    unban them.

-- ---------------------------------------------------------------------------
-- 1. Tickets tied to an address
-- ---------------------------------------------------------------------------

-- The address ("host:port", lower case) the player was joining when the ticket was made.
alter table public.game_tickets add column server text;

-- The addresses players join an official server at ("host:port", lower case): every one it is
-- listed under, including the port browser builds use. Empty = tickets are not checked against
-- an address on this server (the relay risk stays for it).
alter table public.game_servers
  add column addresses text[] not null default '{}'::text[];

-- An address the way it is stored and compared: trimmed, lower case; null when there is none.
create function public.game_address(p_address text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(lower(btrim(p_address)), '');
$$;

-- True for an address on the player's own machine ("127.0.0.1:7777", "localhost:7770", "[::1]:7777").
create function public.game_address_is_local(p_address text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    regexp_replace(public.game_address(p_address), ':[0-9]+$', '')
      in ('127.0.0.1', 'localhost', '::1', '[::1]'),
    false);
$$;

-- For the owner only: sets the addresses players join a server at. Returns how many servers
-- of that name were changed (0 = no such server).
create function public.game_server_set_addresses(p_product text, p_name text, p_addresses text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text[];
  v_done  integer;
begin
  select coalesce(array_agg(distinct public.game_address(a)), '{}'::text[]) into v_clean
  from unnest(coalesce(p_addresses, '{}'::text[])) a
  where public.game_address(a) is not null;

  if exists (select 1 from unnest(v_clean) a where char_length(a) > 255 or a !~ ':[0-9]{1,5}$') then
    raise exception 'bad_address' using errcode = '22023';
  end if;

  update public.game_servers
  set addresses = v_clean
  where product_id = p_product and name = p_name;

  get diagnostics v_done = row_count;
  return v_done;
end;
$$;

revoke execute on function public.game_server_set_addresses(text, text, text[]) from public, anon, authenticated;
grant execute on function public.game_server_set_addresses(text, text, text[]) to service_role;

-- Called by the game as the signed-in player. Returns a ticket good for two minutes, made for
-- the server at p_server (the "host:port" the game is joining; null from builds older than this).
-- Asking again cancels the player's earlier unused tickets for that product.
drop function public.game_ticket_create(text);

create function public.game_ticket_create(p_product text, p_server text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user   uuid := auth.uid();
  v_server text := public.game_address(p_server);
  v_ticket text;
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

  delete from public.game_tickets
  where (user_id = v_user and product_id = p_product)
     or expires_at < now() - interval '1 hour';

  v_ticket := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.game_tickets (ticket_hash, user_id, product_id, expires_at, server)
  values (encode(extensions.digest(v_ticket, 'sha256'), 'hex'), v_user, p_product,
          now() + interval '2 minutes', v_server);

  return v_ticket;
end;
$$;

revoke execute on function public.game_ticket_create(text, text) from public, anon;
grant execute on function public.game_ticket_create(text, text) to authenticated;

-- Entering now checks the ticket was made for this server. p_local says the player's connection
-- comes from the server's own machine (as the server sees it); only then is a ticket made for a
-- local address ("127.0.0.1:7777") taken, so testing on one machine needs nothing set up.
-- A ticket made for somewhere else raises ticket_for_another_server and is not spent.
-- A server with no addresses recorded takes any ticket, and the answer says so.
-- Returns { user_id, is_guest, player_number, data, version, is_new, banned, address_checked }.
drop function public.game_character_enter(text, text, text);

create function public.game_character_enter(
  p_server_key text, p_ticket text, p_product text, p_local boolean default false)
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

  v_who := public.game_ticket_redeem(p_ticket, p_product);
  v_user := (v_who ->> 'user_id')::uuid;

  insert into public.game_characters (product_id, user_id)
  values (p_product, v_user)
  on conflict (product_id, user_id) do nothing;

  select * into v_row
  from public.game_characters
  where product_id = p_product and user_id = v_user
  for update;

  if not v_row.banned then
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
    'banned', v_row.banned,
    'address_checked', v_checked);
end;
$$;

revoke execute on function public.game_character_enter(text, text, text, boolean) from public;
grant execute on function public.game_character_enter(text, text, text, boolean) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Bans by player number
-- ---------------------------------------------------------------------------

-- An official server bans or unbans a player of its game by their player number: for a player
-- the server has no record of itself. Returns false when no player has that number.
create function public.game_character_set_ban_by_number(
  p_server_key text, p_product text, p_player_number bigint, p_banned boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server uuid := public.game_server_of(p_server_key, p_product);
  v_user   uuid;
begin
  if p_player_number is null or p_banned is null then
    raise exception 'bad_ban' using errcode = '22023';
  end if;

  select c.user_id into v_user
  from public.game_characters c
  where c.product_id = p_product and c.player_number = p_player_number;

  if v_user is null then
    return false;
  end if;

  update public.game_characters
  set banned = p_banned,
      banned_at = case when p_banned then now() else null end,
      banned_by = case when p_banned then v_server else null end
  where product_id = p_product and user_id = v_user and banned is distinct from p_banned;

  return true;
end;
$$;

revoke execute on function public.game_character_set_ban_by_number(text, text, bigint, boolean) from public;
grant execute on function public.game_character_set_ban_by_number(text, text, bigint, boolean) to anon, authenticated, service_role;
