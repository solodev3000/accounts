-- Friends lists say when an offline friend was last around.
--
-- friends_list() gains last_seen_at: the time of the friend's last heartbeat(). Like online and
-- current_product it is only filled in for accepted friends, so a pending request still tells
-- neither side anything about the other's presence. A friend who has never reported has none.
-- The return type changes, so the function is dropped and made again; its grants are put back below.

drop function public.friends_list();

create function public.friends_list()
returns table (
  user_id uuid, username text, display_name text, avatar_url text,
  status text, online boolean, current_product text, last_seen_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.username::text,
    p.display_name,
    p.avatar_url,
    case
      when f.status = 'accepted' then 'accepted'
      when f.requested_by = auth.uid() then 'outgoing'
      else 'incoming'
    end,
    f.status = 'accepted' and p.last_seen_at > now() - interval '2 minutes',
    case when f.status = 'accepted' and p.last_seen_at > now() - interval '2 minutes'
         then p.current_product end,
    case when f.status = 'accepted' then p.last_seen_at end
  from public.friendships f
  join public.profiles p
    on p.id = case when f.user_low = auth.uid() then f.user_high else f.user_low end
  where auth.uid() in (f.user_low, f.user_high);
$$;

revoke execute on function public.friends_list() from public, anon;
grant execute on function public.friends_list() to authenticated;
