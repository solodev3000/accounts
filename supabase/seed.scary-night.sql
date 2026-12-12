-- Registers Scary Night as a product of the shared account, the same way Kill Comedy was:
-- run once in the Supabase SQL editor. Safe to run again (it changes nothing the second time).
-- The game's client and dedicated server use the id 'scary-night'
-- (Assets/Resources/AccountsSettings.asset and Server/server.json in W:\Scary Night).

insert into public.products (id, name, redirect_uris) values (
  'scary-night', 'Scary Night',
  array[
    'http://127.0.0.1:*'             -- desktop builds (browser sign-in returns to a local port)
  ])
on conflict (id) do nothing;

-- Not done here: an official-server key. Scary Night's server redeems tickets with game_ticket_redeem,
-- which needs no key. When it should use game_character_enter (player numbers, bans, the address
-- check), register it with:  select public.game_server_register('scary-night', '<server name>');
-- That returns the key once; it must never ship in a client.
