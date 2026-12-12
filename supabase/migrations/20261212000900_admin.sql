-- The admin page: accounts.monteworks.com/admin.
--
-- An admin is an account listed in public.admins. The website holds no secret key, so the page
-- works like the account page does: it calls the functions below as the signed-in admin, and
-- each one checks the list before doing anything. A session handed to a product by the browser
-- hand-off never counts as an admin, and neither does a guest.
-- Everything an admin changes is written to admin_log.
-- More admins: insert into public.admins (user_id) values ('<account id>');

create table public.admins (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

-- The owner's main account (DingDing), where it exists.
insert into public.admins (user_id)
select p.id from public.profiles p
where p.username::text = 'DingDing' and p.id::text like '450e717b%'
on conflict do nothing;

create table public.admin_log (
  id          bigint generated always as identity primary key,
  admin_id    uuid not null,
  action      text not null,
  target_user uuid,
  product_id  text,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index admin_log_recent on public.admin_log (created_at desc);

alter table public.admin_log enable row level security;
revoke all on public.admin_log from anon, authenticated;

-- True when the caller is an admin using their own sign-in.
create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid())
    and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
    and not exists (
      select 1 from public.handoff_sessions h
      where h.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid);
$$;

revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Raises not_admin unless the caller is one, and returns their id. Used by every admin function.
create function public.admin_check()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

revoke execute on function public.admin_check() from public, anon, authenticated;

-- The page's front: numbers, the last backup, open appeals and the latest log entries.
create function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  return jsonb_build_object(
    'accounts', (select count(*) from auth.users u where not coalesce(u.is_anonymous, false)),
    'guests', (select count(*) from auth.users u where coalesce(u.is_anonymous, false)),
    'online', (select count(*) from public.profiles p where p.last_seen_at > now() - interval '2 minutes'),
    'bans', (select count(*) from public.game_characters c where c.banned and c.banned_until > now()),
    'backup', public.backup_status(),
    'appeals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'user_id', a.user_id, 'username', p.username::text, 'display_name', p.display_name,
        'product_id', a.product_id, 'message', a.message, 'created_at', a.created_at,
        'banned_until', c.banned_until, 'ban_reason', c.ban_reason, 'ban_note', n.note) order by a.created_at)
      from public.ban_appeals a
      join public.profiles p on p.id = a.user_id
      left join public.game_characters c on c.user_id = a.user_id and c.product_id = a.product_id
      left join public.game_ban_notes n on n.user_id = a.user_id and n.product_id = a.product_id
      where a.status = 'open'), '[]'::jsonb),
    'log', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at desc)
      from (
        select g.id, g.action, g.product_id, g.detail, g.created_at, g.target_user,
               ap.username::text as admin_name, tp.username::text as target_name
        from public.admin_log g
        left join public.profiles ap on ap.id = g.admin_id
        left join public.profiles tp on tp.id = g.target_user
        order by g.created_at desc limit 50) l), '[]'::jsonb));
end;
$$;

-- Finds players: by account id, by a game's player number, or by the start of a username or
-- email. Up to 20.
create function public.admin_find(p_query text)
returns table (
  id uuid, username text, display_name text, email text, is_guest boolean,
  created_at timestamptz, last_seen_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
  -- % and _ are taken as written, not as wildcards.
  v_like  text := replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.admin_check();
  if char_length(v_query) < 2 then
    return;
  end if;

  return query
  select u.id, p.username::text, p.display_name, u.email::text, coalesce(u.is_anonymous, false),
         u.created_at, p.last_seen_at
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id::text = lower(v_query)
     or p.username::text ilike v_like
     or u.email::text ilike v_like
     or (v_query ~ '^[0-9]{1,18}$' and exists (
           select 1 from public.game_characters c
           where c.user_id = u.id and c.player_number = v_query::bigint))
  order by p.last_seen_at desc nulls last
  limit 20;
end;
$$;

-- Everything the page shows about one player.
create function public.admin_player(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  if not exists (select 1 from auth.users u where u.id = p_user) then
    return null;
  end if;

  return jsonb_build_object(
    'account', (
      select jsonb_build_object(
        'id', u.id, 'email', u.email, 'is_guest', coalesce(u.is_anonymous, false),
        'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at)
      from auth.users u where u.id = p_user),
    'profile', (
      select jsonb_build_object(
        'username', p.username::text, 'display_name', p.display_name, 'is_public', p.is_public,
        'last_seen_at', p.last_seen_at, 'current_product', p.current_product)
      from public.profiles p where p.id = p_user),
    'sign_in_methods', coalesce((
      select jsonb_agg(i.provider order by i.created_at) from auth.identities i where i.user_id = p_user), '[]'::jsonb),
    'platform_links', coalesce((
      select jsonb_agg(jsonb_build_object('platform', l.platform, 'platform_user_id', l.platform_user_id))
      from public.platform_links l where l.user_id = p_user), '[]'::jsonb),
    'sessions', (select count(*) from auth.sessions s where s.user_id = p_user),
    'wallets', coalesce((
      select jsonb_agg(jsonb_build_object('currency_id', w.currency_id, 'balance', w.balance) order by w.currency_id)
      from public.wallets w where w.user_id = p_user), '[]'::jsonb),
    'ledger', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.id desc)
      from (
        select g.id, g.currency_id, g.delta, g.balance_after, g.reason, g.created_at
        from public.ledger g where g.user_id = p_user order by g.id desc limit 20) l), '[]'::jsonb),
    'owned', coalesce((
      select jsonb_agg(jsonb_build_object('sku_id', e.sku_id, 'source', e.source, 'granted_at', e.granted_at)
                       order by e.granted_at desc)
      from public.entitlements e where e.user_id = p_user), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', g.id,
        'first_played_at', pp.first_played_at,
        'player_number', c.player_number,
        'banned', coalesce(c.banned and c.banned_until > now(), false),
        'banned_at', case when c.banned and c.banned_until > now() then c.banned_at end,
        'banned_until', case when c.banned and c.banned_until > now() then c.banned_until end,
        'ban_reason', case when c.banned and c.banned_until > now() then c.ban_reason end,
        'ban_note', case when c.banned and c.banned_until > now() then n.note end) order by g.id)
      from public.products g
      left join public.product_plays pp on pp.product_id = g.id and pp.user_id = p_user
      left join public.game_characters c on c.product_id = g.id and c.user_id = p_user
      left join public.game_ban_notes n on n.product_id = g.id and n.user_id = p_user
      where not g.is_website), '[]'::jsonb),
    'appeals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'product_id', a.product_id, 'message', a.message, 'status', a.status,
        'answer', a.answer, 'created_at', a.created_at) order by a.created_at desc)
      from public.ban_appeals a where a.user_id = p_user), '[]'::jsonb));
end;
$$;

-- Bans a player from a game, or lifts the ban. The same rules as a server's ban: 3 days when no
-- length is given, 45 days at most. Works for a player who has not played that game yet.
create function public.admin_set_ban(
  p_user uuid, p_product text, p_banned boolean,
  p_hours integer default null, p_reason text default null, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.admin_check();
begin
  if p_user is null or p_banned is null
     or not exists (select 1 from auth.users u where u.id = p_user)
     or not exists (select 1 from public.products g where g.id = p_product and not g.is_website) then
    raise exception 'bad_ban' using errcode = '22023';
  end if;

  insert into public.game_characters (product_id, user_id)
  values (p_product, p_user)
  on conflict (product_id, user_id) do nothing;

  perform public.game_ban_apply(null, p_product, p_user, p_banned, p_hours, p_reason, p_note);

  insert into public.admin_log (admin_id, action, target_user, product_id, detail)
  values (v_admin, case when p_banned then 'ban' else 'unban' end, p_user, p_product,
          case when p_banned
               then jsonb_build_object('hours', coalesce(p_hours, 72), 'reason', nullif(btrim(coalesce(p_reason, '')), ''))
               else '{}'::jsonb end);
end;
$$;

-- Answers an open appeal; accepting lifts the ban.
create function public.admin_answer_appeal(p_appeal bigint, p_accept boolean, p_answer text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin  uuid := public.admin_check();
  v_appeal public.ban_appeals;
begin
  select * into v_appeal from public.ban_appeals where id = p_appeal;
  perform public.ban_appeal_answer(p_appeal, p_accept, p_answer);

  insert into public.admin_log (admin_id, action, target_user, product_id, detail)
  values (v_admin, case when p_accept then 'appeal_accepted' else 'appeal_refused' end,
          v_appeal.user_id, v_appeal.product_id,
          jsonb_build_object('answer', nullif(btrim(coalesce(p_answer, '')), '')));
end;
$$;

-- Adds currency to a player's wallet, or takes it away (a negative amount). The reason shows in
-- the player's own activity list. Returns the new balance.
create function public.admin_grant_currency(p_user uuid, p_currency text, p_amount bigint, p_reason text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin   uuid := public.admin_check();
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_balance bigint;
begin
  if p_amount is null or p_amount = 0 or abs(p_amount) > 1000000
     or char_length(v_reason) < 1 or char_length(v_reason) > 80
     or not exists (select 1 from auth.users u where u.id = p_user)
     or not exists (select 1 from public.currencies c where c.id = p_currency) then
    raise exception 'bad_grant' using errcode = '22023';
  end if;

  v_balance := public.wallet_apply(
    p_user, p_currency, p_amount, 'support: ' || v_reason, 'admin:' || gen_random_uuid()::text);

  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'grant_currency', p_user,
          jsonb_build_object('currency', p_currency, 'amount', p_amount, 'reason', v_reason));
  return v_balance;
end;
$$;

-- Gives a player an item. A currency pack hands out its currency, as it would when bought.
create function public.admin_grant_item(p_user uuid, p_sku text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.admin_check();
begin
  if not exists (select 1 from auth.users u where u.id = p_user) then
    raise exception 'bad_grant' using errcode = '22023';
  end if;

  perform public.grant_sku(p_user, p_sku, 'admin:' || gen_random_uuid()::text, 'grant');
  perform public.unlocks_grant(p_user);

  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'grant_item', p_user, jsonb_build_object('sku', p_sku));
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.admin_overview()', 'public.admin_find(text)', 'public.admin_player(uuid)',
    'public.admin_set_ban(uuid, text, boolean, integer, text, text)',
    'public.admin_answer_appeal(bigint, boolean, text)',
    'public.admin_grant_currency(uuid, text, bigint, text)', 'public.admin_grant_item(uuid, text)']
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
