-- Download my data: everything the account holds, as one JSON document.
--
-- The other half of "delete my account": the same tables that deleting erases, read out for
-- their owner. The account page's "Download my data" button calls this and saves the answer as
-- a file. Other players appear only where the account names them (friends and blocks, by id and
-- names). Left out: password hashes and tokens, one-time codes and tickets, and the owner's
-- private note on a ban.
-- A session handed to a product by the browser hand-off may not take a copy (the same rule as
-- deleting the account).

create function public.account_export()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_current uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if exists (select 1 from public.handoff_sessions h where h.session_id = v_current) then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'exported_at', now(),
    'account', (
      select jsonb_build_object(
        'id', u.id, 'email', u.email, 'is_guest', coalesce(u.is_anonymous, false),
        'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at)
      from auth.users u where u.id = v_user),
    'sign_in_methods', coalesce((
      select jsonb_agg(jsonb_build_object(
        'provider', i.provider, 'email', i.identity_data ->> 'email', 'added_at', i.created_at) order by i.created_at)
      from auth.identities i where i.user_id = v_user), '[]'::jsonb),
    'profile', (select to_jsonb(p) from public.profiles p where p.id = v_user),
    'platform_links', coalesce((
      select jsonb_agg(to_jsonb(l) - 'user_id') from public.platform_links l where l.user_id = v_user), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'signed_in_at', coalesce(h.created_at, s.created_at),
        'last_active_at', greatest(coalesce(h.created_at, s.created_at), s.refreshed_at at time zone 'utc'),
        'user_agent', s.user_agent, 'ip', host(s.ip), 'product_id', h.product_id) order by s.created_at)
      from auth.sessions s left join public.handoff_sessions h on h.session_id = s.id
      where s.user_id = v_user), '[]'::jsonb),
    'games_played', coalesce((
      select jsonb_agg(to_jsonb(pp) - 'user_id' order by pp.first_played_at)
      from public.product_plays pp where pp.user_id = v_user), '[]'::jsonb),
    'wallets', coalesce((
      select jsonb_agg(to_jsonb(w) - 'user_id' order by w.currency_id)
      from public.wallets w where w.user_id = v_user), '[]'::jsonb),
    'ledger', coalesce((
      select jsonb_agg(to_jsonb(l) - 'user_id' - 'idempotency_key' order by l.id)
      from public.ledger l where l.user_id = v_user), '[]'::jsonb),
    'owned', coalesce((
      select jsonb_agg(to_jsonb(e) - 'user_id' order by e.granted_at)
      from public.entitlements e where e.user_id = v_user), '[]'::jsonb),
    'reward_claims', coalesce((
      select jsonb_agg(to_jsonb(c) - 'user_id' - 'id' order by c.claimed_at)
      from public.reward_claims c where c.user_id = v_user), '[]'::jsonb),
    'saves', coalesce((
      select jsonb_agg(to_jsonb(s) - 'user_id' order by s.product_id, s.slot)
      from public.saves s where s.user_id = v_user), '[]'::jsonb),
    'characters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', c.product_id, 'player_number', c.player_number, 'data', c.data,
        'version', c.version, 'created_at', c.created_at, 'updated_at', c.updated_at,
        'banned', c.banned and c.banned_until > now(),
        'banned_at', case when c.banned and c.banned_until > now() then c.banned_at end,
        'banned_until', case when c.banned and c.banned_until > now() then c.banned_until end,
        'ban_reason', case when c.banned and c.banned_until > now() then c.ban_reason end) order by c.product_id)
      from public.game_characters c where c.user_id = v_user), '[]'::jsonb),
    'ban_appeals', coalesce((
      select jsonb_agg(to_jsonb(a) - 'user_id' - 'id' order by a.created_at)
      from public.ban_appeals a where a.user_id = v_user), '[]'::jsonb),
    'scores', coalesce((
      select jsonb_agg(to_jsonb(s) - 'user_id' order by s.leaderboard_id)
      from public.leaderboard_scores s where s.user_id = v_user), '[]'::jsonb),
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', o.id, 'username', o.username::text, 'display_name', o.display_name,
        'status', case when f.status = 'accepted' then 'accepted'
                       when f.requested_by = v_user then 'outgoing' else 'incoming' end,
        'since', coalesce(f.responded_at, f.created_at)) order by f.created_at)
      from public.friendships f
      join public.profiles o on o.id = case when f.user_low = v_user then f.user_high else f.user_low end
      where v_user in (f.user_low, f.user_high)), '[]'::jsonb),
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', o.id, 'username', o.username::text, 'display_name', o.display_name, 'since', b.created_at)
        order by b.created_at)
      from public.blocks b join public.profiles o on o.id = b.blocked
      where b.blocker = v_user), '[]'::jsonb));
end;
$$;

revoke execute on function public.account_export() from public, anon;
grant execute on function public.account_export() to authenticated;
