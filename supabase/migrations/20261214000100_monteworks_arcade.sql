-- The Monteworks Arcade (arcade.monteworks.com) signs people in as itself, the way monteworks.com does: its
-- top-right button shows who's signed in and which friends are online, its Friends section manages friends, and
-- while it's open it reports the player as there (heartbeat('monteworks-arcade')), so friends see
-- "In Monteworks Arcade". The page says which product it is with <meta name="accounts-product">.
-- The sign-in comes back to assets/live/signed-in.html. It's a website, so it never takes over from a game
-- that's still reporting (see 20261211000300_websites_give_way.sql).

insert into public.products (id, name, redirect_uris, is_website) values (
  'monteworks-arcade', 'Monteworks Arcade',
  array[
    'https://arcade.monteworks.com/assets/live/signed-in.html'
  ],
  true)
on conflict (id) do nothing;
