-- Progress a server could not send. When the database cannot be reached, a server keeps its
-- players' characters on its own disk; if it then stops before the database is back, those
-- copies are newer than what is stored here. The server marks them, and at its next start hands
-- each one back with the version it last knew was stored. It is taken only if nothing has been
-- saved since (the version is still that one), so another server's later save is never undone.

-- Saving now also tells the server the version each character it saved is at, so the server
-- always knows what it last got through.
-- Returns { "lost": [user ids this server no longer holds], "banned": [user ids that are banned],
--           "versions": { "<user id>": version, ... } for the characters it still holds }.
create or replace function public.game_characters_save(p_server_key text, p_product text, p_saves jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server   uuid := public.game_server_of(p_server_key, p_product);
  v_item     jsonb;
  v_user     uuid;
  v_version  integer;
  v_lost     jsonb := '[]'::jsonb;
  v_banned   jsonb := '[]'::jsonb;
  v_versions jsonb := '{}'::jsonb;
begin
  if p_saves is null or jsonb_typeof(p_saves) <> 'array' or jsonb_array_length(p_saves) > 500 then
    raise exception 'bad_saves' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_saves)
  loop
    v_user := (v_item ->> 'user_id')::uuid;
    v_version := null;

    update public.game_characters c
    set data = case when jsonb_typeof(v_item -> 'data') = 'object' then v_item -> 'data' else c.data end,
        version = case when jsonb_typeof(v_item -> 'data') = 'object' then c.version + 1 else c.version end,
        updated_at = case when jsonb_typeof(v_item -> 'data') = 'object' then now() else c.updated_at end,
        held_by = case when coalesce((v_item ->> 'release')::boolean, false) then null else v_server end,
        held_until = case when coalesce((v_item ->> 'release')::boolean, false) then null
                          else now() + interval '90 seconds' end
    where c.product_id = p_product and c.user_id = v_user
      -- Still this server's, or nobody's since its hold ran out
      and (c.held_by = v_server or c.held_by is null or c.held_until <= now())
    returning c.version into v_version;

    if v_version is null then
      v_lost := v_lost || to_jsonb(v_user);
    else
      v_versions := v_versions || jsonb_build_object(v_user::text, v_version);
    end if;

    if exists (select 1 from public.game_characters c
               where c.product_id = p_product and c.user_id = v_user and c.banned) then
      v_banned := v_banned || to_jsonb(v_user);
    end if;
  end loop;

  return jsonb_build_object('lost', v_lost, 'banned', v_banned, 'versions', v_versions);
end;
$$;

-- A server hands back a character it could not send earlier. Taken only when the stored
-- character is still at p_version (nothing was saved since the server last got through) and no
-- other server holds it. The hold is left as it is. Returns the new version, or 0 when the
-- stored character is kept.
create function public.game_character_recover(
  p_server_key text, p_product text, p_user uuid, p_version integer, p_data jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_server  uuid := public.game_server_of(p_server_key, p_product);
  v_version integer;
begin
  if p_user is null or p_version is null or p_version < 0
     or p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'bad_character' using errcode = '22023';
  end if;

  update public.game_characters c
  set data = p_data, version = c.version + 1, updated_at = now()
  where c.product_id = p_product and c.user_id = p_user and c.version = p_version
    and (c.held_by = v_server or c.held_by is null or c.held_until <= now())
  returning c.version into v_version;

  return coalesce(v_version, 0);
end;
$$;

revoke execute on function public.game_character_recover(text, text, uuid, integer, jsonb) from public;
grant execute on function public.game_character_recover(text, text, uuid, integer, jsonb) to anon, authenticated, service_role;
