-- Tomato Toss on monteworks.com: signed-in players put their scores on the club's top five under
-- their account.
--
-- The game (a page on monteworks.com) signs in through the browser hand-off, so it needs a product
-- that may receive codes on the page it signs in with. When a set makes the board, the game asks
-- for a game ticket for 'tomato-toss' and sends only that with the score. The scoreboard (a
-- Cloudflare Worker with the public key) redeems it with game_ticket_redeem() and learns the
-- account id; the session never leaves the player's browser.

insert into public.products (id, name, redirect_uris) values (
  'tomato-toss', 'Tomato Toss',
  array[
    'https://monteworks.com/assets/play/tomato-toss/signed-in.html',
    'https://www.monteworks.com/assets/play/tomato-toss/signed-in.html'
  ])
on conflict (id) do nothing;

-- The names the scoreboard shows for account ids it already holds (from redeemed tickets). It
-- asks once a day as well, so a new name reaches the board and an account that is gone (deleted,
-- or a guest cleared out) comes off it: an id that no longer exists is simply not returned.
-- Up to 200 ids a call. Ids are not guessable, and these names are the ones the board shows anyway.
create function public.scoreboard_names(p_ids uuid[])
returns table (id uuid, username text, display_name text, is_guest boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, p.username::text, p.display_name, coalesce(u.is_anonymous, false)
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = any (p_ids[1:200]);
$$;

revoke execute on function public.scoreboard_names(uuid[]) from public;
grant execute on function public.scoreboard_names(uuid[]) to anon, authenticated, service_role;
