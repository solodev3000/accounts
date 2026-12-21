-- Apartment Horrors (W:\Apartment Horrors), the studio's second game, signs in as itself: its tickets are made for
-- 'apartment-horrors' (its Assets/Resources/AccountsSettings.asset), and while someone plays it their friends see
-- "In Apartment Horrors". Desktop builds take the browser sign-in back on a local port, as Kill Comedy's do.
-- No official-server key yet: its servers keep their own player records (see seed.apartment-horrors.sql).

insert into public.products (id, name, redirect_uris) values (
  'apartment-horrors', 'Apartment Horrors',
  array[
    'http://127.0.0.1:*'
  ])
on conflict (id) do nothing;
