-- The Monteworks website (monteworks.com) signs people in as itself: its header shows who's signed in and
-- which friends are online, its Friends section manages friends, and while it's open it reports the player
-- as there (heartbeat('monteworks')), so friends see "In monteworks.com". Tomato Toss on the same site
-- shares the sign-in and reports 'tomato-toss' while it's played.
-- The sign-in comes back to assets/live/signed-in.html. Another Monteworks site (such as the Arcade) is
-- added to this list once it has an address of its own.

insert into public.products (id, name, redirect_uris) values (
  'monteworks', 'monteworks.com',
  array[
    'https://monteworks.com/assets/live/signed-in.html',
    'https://www.monteworks.com/assets/live/signed-in.html'
  ])
on conflict (id) do nothing;
