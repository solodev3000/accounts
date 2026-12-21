-- Registers Apartment Horrors as a product of the shared account. DONE 2026-12-21 by the migration
-- 20261221000100_apartment_horrors.sql (the same insert); this file stays for a local stack and for the key note below.
-- Safe to run again (it changes nothing the second time).
-- The game's client and dedicated server use the id 'apartment-horrors'
-- (Assets/Resources/AccountsSettings.asset in W:\Apartment Horrors).
-- Friends then see "In Apartment Horrors" while someone plays it.

insert into public.products (id, name, redirect_uris) values (
  'apartment-horrors', 'Apartment Horrors',
  array[
    'http://127.0.0.1:*'             -- desktop builds (browser sign-in returns to a local port)
  ])
on conflict (id) do nothing;

-- Not done here: an official-server key. The game's servers redeem tickets with game_ticket_redeem, which needs no
-- key, and keep their players' records themselves. When it should keep them in the database (game_character_enter:
-- player numbers, bans, the address check), register a server with:
--   select public.game_server_register('apartment-horrors', '<server name>');
-- That returns the key once; it must never ship in a client.
