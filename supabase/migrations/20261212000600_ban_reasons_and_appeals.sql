-- Bans end, say why, and can be appealed.
--
-- 1. No ban is for ever. Every ban has an end (banned_until): 3 days unless the server says
--    otherwise, and never more than 45 days after it began. A ban whose end has passed counts as
--    no ban everywhere, so nothing has to run to lift it. Bans from before this change end 45
--    days after they were set.
-- 2. A ban can carry a reason the player is shown, and a note only the owner sees.
-- 3. A banned player can appeal once per ban from their account page. The owner answers; saying
--    yes lifts the ban.

-- ---------------------------------------------------------------------------
-- 1. What a ban carries
-- ---------------------------------------------------------------------------
alter table public.game_characters
  add column banned_until timestamptz,
  add column ban_reason   text check (char_length(ban_reason) <= 200);

update public.game_characters
set banned_at = coalesce(banned_at, now()),
    banned_until = coalesce(banned_at, now()) + interval '45 days'
where banned;

alter table public.game_characters
  add constraint game_characters_ban_ends check (
    not banned
    or (banned_at is not null and banned_until is not null
        and banned_until <= banned_at + interval '45 days'));

-- The owner's note about a ban. Kept apart from the character, which its player can read.
create table public.game_ban_notes (
  product_id text not null,
  user_id    uuid not null,
  note       text not null check (char_length(note) between 1 and 1000),
  primary key (product_id, user_id),
  foreign key (product_id, user_id) references public.game_characters (product_id, user_id) on delete cascade
);

alter table public.game_ban_notes enable row level security;
revoke all on public.game_ban_notes from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Appeals
-- ---------------------------------------------------------------------------
create table public.ban_appeals (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  product_id  text not null references public.products (id) on delete cascade,
  -- Which ban: the time it began. One appeal per ban.
  banned_at   timestamptz not null,
  message     text not null check (char_length(message) between 1 and 1000),
  status      text not null default 'open' check (status in ('open', 'accepted', 'refused')),
  answer      text check (char_length(answer) <= 1000),
  created_at  timestamptz not null default now(),
  answered_at timestamptz,
  unique (user_id, product_id, banned_at)
);

alter table public.ban_appeals enable row level security;
create policy "players read their own appeals"
  on public.ban_appeals for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.ban_appeals from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Setting and lifting a ban
-- ---------------------------------------------------------------------------

-- The one place a ban is set or lifted. Not callable by clients; the functions below check who
-- is asking first. p_server is the game server that asked, or null for the owner.
--   Banning: p_hours is how long from now (3 days when not given, 45 days at most, and the end
--   is never later than 45 days after the ban began). Banning someone who is already banned
--   changes the end, and the reason and note when new ones are given.
--   Lifting: clears the ban and what it carried, and closes an open appeal as accepted.
create function public.game_ban_apply(
  p_server uuid, p_product text, p_user uuid, p_banned boolean,
  p_hours integer, p_reason text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hours  integer := coalesce(p_hours, 72);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_new    boolean;
begin
  if p_banned then
    if v_hours < 1 or char_length(v_reason) > 200 or char_length(v_note) > 1000 then
      raise exception 'bad_ban' using errcode = '22023';
    end if;
    if v_hours > 1080 then
      raise exception 'ban_too_long' using errcode = '22023';
    end if;

    update public.game_characters c
    set banned = true,
        banned_by = p_server,
        banned_at = case when c.banned and c.banned_until > now() then c.banned_at else now() end,
        banned_until = least(
          now() + make_interval(hours => v_hours),
          case when c.banned and c.banned_until > now() then c.banned_at else now() end + interval '45 days'),
        ban_reason = coalesce(v_reason, case when c.banned and c.banned_until > now() then c.ban_reason end)
    where c.product_id = p_product and c.user_id = p_user
    returning c.banned_at = now() into v_new;

    -- A new ban starts with no note; a ban that carries on keeps its note unless a new one came.
    if v_new then
      delete from public.game_ban_notes n where n.product_id = p_product and n.user_id = p_user;
    end if;
    if v_note is not null then
      insert into public.game_ban_notes (product_id, user_id, note) values (p_product, p_user, v_note)
      on conflict (product_id, user_id) do update set note = excluded.note;
    end if;
  else
    update public.ban_appeals a
    set status = 'accepted', answered_at = now()
    from public.game_characters c
    where c.product_id = p_product and c.user_id = p_user
      and a.product_id = c.product_id and a.user_id = c.user_id and a.banned_at = c.banned_at
      and a.status = 'open';

    update public.game_characters c
    set banned = false, banned_at = null, banned_by = null, banned_until = null, ban_reason = null
    where c.product_id = p_product and c.user_id = p_user and c.banned;

    delete from public.game_ban_notes n where n.product_id = p_product and n.user_id = p_user;
  end if;
end;
$$;

revoke execute on function public.game_ban_apply(uuid, text, uuid, boolean, integer, text, text)
  from public, anon, authenticated;

-- An official server bans or unbans a player of its game. Works whoever holds the character,
-- and for an account that has not played yet (the row is made, so the ban is waiting for them).
-- Returns false when there is no such account. A server that sends only the first four values
-- (as servers did before bans had lengths) gives a 3-day ban with no reason.
drop function public.game_character_set_ban(text, text, uuid, boolean);

create function public.game_character_set_ban(
  p_server_key text, p_product text, p_user uuid, p_banned boolean,
  p_hours integer default null, p_reason text default null, p_note text default null)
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

  perform public.game_ban_apply(v_server, p_product, p_user, p_banned, p_hours, p_reason, p_note);
  return true;
end;
$$;

revoke execute on function public.game_character_set_ban(text, text, uuid, boolean, integer, text, text) from public;
grant execute on function public.game_character_set_ban(text, text, uuid, boolean, integer, text, text)
  to anon, authenticated, service_role;

-- The same by player number: for a player the server has no record of itself. Returns false
-- when no player has that number.
drop function public.game_character_set_ban_by_number(text, text, bigint, boolean);

create function public.game_character_set_ban_by_number(
  p_server_key text, p_product text, p_player_number bigint, p_banned boolean,
  p_hours integer default null, p_reason text default null, p_note text default null)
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

  perform public.game_ban_apply(v_server, p_product, v_user, p_banned, p_hours, p_reason, p_note);
  return true;
end;
$$;

revoke execute on function public.game_character_set_ban_by_number(text, text, bigint, boolean, integer, text, text) from public;
grant execute on function public.game_character_set_ban_by_number(text, text, bigint, boolean, integer, text, text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Servers: a ban that has ended is no ban, and the answer says when and why
-- ---------------------------------------------------------------------------

-- As before, and the answer now also carries banned_until and ban_reason (both null unless banned).
-- Returns { user_id, is_guest, player_number, data, version, is_new, banned, banned_until,
--           ban_reason, address_checked }.
create or replace function public.game_character_enter(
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

  v_who := public.game_ticket_redeem(p_ticket, p_product);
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
    'address_checked', v_checked);
end;
$$;

-- As before, and the answer now also carries "bans": when and why, for each id in "banned".
-- Returns { "lost": [...], "banned": [user ids that are banned], "versions": { ... },
--           "bans": { "<user id>": { "until": time, "reason": text or null }, ... } }.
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
  v_ban      jsonb;
  v_lost     jsonb := '[]'::jsonb;
  v_banned   jsonb := '[]'::jsonb;
  v_bans     jsonb := '{}'::jsonb;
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

    v_ban := null;
    select jsonb_build_object('until', c.banned_until, 'reason', c.ban_reason) into v_ban
    from public.game_characters c
    where c.product_id = p_product and c.user_id = v_user and c.banned and c.banned_until > now();
    if v_ban is not null then
      v_banned := v_banned || to_jsonb(v_user);
      v_bans := v_bans || jsonb_build_object(v_user::text, v_ban);
    end if;
  end loop;

  return jsonb_build_object('lost', v_lost, 'banned', v_banned, 'versions', v_versions, 'bans', v_bans);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Players: see a ban, appeal it
-- ---------------------------------------------------------------------------

-- The caller's bans that are in force, each with its appeal if one was sent.
create function public.my_bans()
returns table (
  product_id text, banned_at timestamptz, banned_until timestamptz, reason text,
  appeal_status text, appeal_message text, appeal_answer text, appealed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.product_id, c.banned_at, c.banned_until, c.ban_reason,
         a.status, a.message, a.answer, a.created_at
  from public.game_characters c
  left join public.ban_appeals a
    on a.user_id = c.user_id and a.product_id = c.product_id and a.banned_at = c.banned_at
  where c.user_id = auth.uid() and c.banned and c.banned_until > now()
  order by c.banned_at desc;
$$;

revoke execute on function public.my_bans() from public, anon;
grant execute on function public.my_bans() to authenticated;

-- Sends the caller's appeal against their ban in p_product. One per ban.
create function public.ban_appeal(p_product text, p_message text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_message text := btrim(coalesce(p_message, ''));
  v_since   timestamptz;
  v_id      bigint;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if char_length(v_message) < 1 or char_length(v_message) > 1000 then
    raise exception 'bad_appeal' using errcode = '22023';
  end if;

  select c.banned_at into v_since
  from public.game_characters c
  where c.product_id = p_product and c.user_id = v_user and c.banned and c.banned_until > now();
  if v_since is null then
    raise exception 'not_banned' using errcode = 'P0001';
  end if;

  insert into public.ban_appeals (user_id, product_id, banned_at, message)
  values (v_user, p_product, v_since, v_message)
  on conflict (user_id, product_id, banned_at) do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'already_appealed' using errcode = 'P0001';
  end if;
  return v_id;
end;
$$;

revoke execute on function public.ban_appeal(text, text) from public, anon;
grant execute on function public.ban_appeal(text, text) to authenticated;

-- For the owner only: answers an open appeal. Accepting lifts the ban it is about (if that ban
-- is still the one in force). The answer text is shown to the player.
create function public.ban_appeal_answer(p_appeal bigint, p_accept boolean, p_answer text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appeal public.ban_appeals;
  v_answer text := nullif(btrim(coalesce(p_answer, '')), '');
begin
  if p_accept is null or char_length(v_answer) > 1000 then
    raise exception 'bad_appeal' using errcode = '22023';
  end if;

  select * into v_appeal from public.ban_appeals where id = p_appeal and status = 'open' for update;
  if not found then
    raise exception 'no_open_appeal' using errcode = 'P0001';
  end if;

  update public.ban_appeals
  set status = case when p_accept then 'accepted' else 'refused' end,
      answer = v_answer, answered_at = now()
  where id = p_appeal;

  if p_accept and exists (
      select 1 from public.game_characters c
      where c.product_id = v_appeal.product_id and c.user_id = v_appeal.user_id
        and c.banned and c.banned_at = v_appeal.banned_at) then
    perform public.game_ban_apply(null, v_appeal.product_id, v_appeal.user_id, false, null, null, null);
  end if;
end;
$$;

revoke execute on function public.ban_appeal_answer(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.ban_appeal_answer(bigint, boolean, text) to service_role;
