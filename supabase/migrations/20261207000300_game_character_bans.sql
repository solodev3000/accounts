-- Bans that follow the player: a ban set by any official server of a game applies on all of
-- them. It is kept beside the character, not inside its data, so a server saving the character
-- can never lift or set it by accident, and it can be set while the player is on another server.

alter table public.game_characters
  add column banned    boolean not null default false,
  add column banned_at timestamptz,
  add column banned_by uuid references public.game_servers (id) on delete set null;

-- An official server bans or unbans a player of its game. Works whoever holds the character,
-- and for an account that has not played yet (the row is made, so the ban is waiting for them).
-- Returns false when there is no such account.
create function public.game_character_set_ban(p_server_key text, p_product text, p_user uuid, p_banned boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server uuid := public.game_server_of(p_server_key, p_product);
begin
  if p_user is null or p_banned is null then
    raise exception 'bad_ban' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    return false;
  end if;

  insert into public.game_characters (product_id, user_id)
  values (p_product, p_user)
  on conflict (product_id, user_id) do nothing;

  update public.game_characters
  set banned = p_banned,
      banned_at = case when p_banned then now() else null end,
      banned_by = case when p_banned then v_server else null end
  where product_id = p_product and user_id = p_user and banned is distinct from p_banned;

  return true;
end;
$$;

revoke execute on function public.game_character_set_ban(text, text, uuid, boolean) from public;
grant execute on function public.game_character_set_ban(text, text, uuid, boolean) to anon, authenticated, service_role;

-- Entering now says whether the player is banned. A banned player's character is not held:
-- the server refuses them, so there is nothing to give back.
-- Returns { user_id, is_guest, player_number, data, version, is_new, banned }.
create or replace function public.game_character_enter(p_server_key text, p_ticket text, p_product text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server uuid := public.game_server_of(p_server_key, p_product);
  v_who    jsonb := public.game_ticket_redeem(p_ticket, p_product);
  v_user   uuid := (v_who ->> 'user_id')::uuid;
  v_row    public.game_characters;
begin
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
    'banned', v_row.banned);
end;
$$;

-- Saving now also tells the server which of the characters it sent are banned, so a player
-- banned from another server while playing here is dropped within one save round.
-- Returns { "lost": [user ids this server no longer holds], "banned": [user ids that are banned] }.
create or replace function public.game_characters_save(p_server_key text, p_product text, p_saves jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server uuid := public.game_server_of(p_server_key, p_product);
  v_item   jsonb;
  v_user   uuid;
  v_lost   jsonb := '[]'::jsonb;
  v_banned jsonb := '[]'::jsonb;
  v_done   integer;
begin
  if p_saves is null or jsonb_typeof(p_saves) <> 'array' or jsonb_array_length(p_saves) > 500 then
    raise exception 'bad_saves' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_saves)
  loop
    v_user := (v_item ->> 'user_id')::uuid;

    update public.game_characters c
    set data = case when jsonb_typeof(v_item -> 'data') = 'object' then v_item -> 'data' else c.data end,
        version = case when jsonb_typeof(v_item -> 'data') = 'object' then c.version + 1 else c.version end,
        updated_at = case when jsonb_typeof(v_item -> 'data') = 'object' then now() else c.updated_at end,
        held_by = case when coalesce((v_item ->> 'release')::boolean, false) then null else v_server end,
        held_until = case when coalesce((v_item ->> 'release')::boolean, false) then null
                          else now() + interval '90 seconds' end
    where c.product_id = p_product and c.user_id = v_user
      -- Still this server's, or nobody's since its hold ran out
      and (c.held_by = v_server or c.held_by is null or c.held_until <= now());

    get diagnostics v_done = row_count;
    if v_done = 0 then
      v_lost := v_lost || to_jsonb(v_user);
    end if;

    if exists (select 1 from public.game_characters c
               where c.product_id = p_product and c.user_id = v_user and c.banned) then
      v_banned := v_banned || to_jsonb(v_user);
    end if;
  end loop;

  return jsonb_build_object('lost', v_lost, 'banned', v_banned);
end;
$$;
