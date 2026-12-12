-- A website never takes over from a game that's still reporting.
--
-- Websites report the player as there (heartbeat('monteworks')) once a minute while they're open, and so do
-- games (Kill Comedy, Tomato Toss). With both running, each report replaced the other, and friends saw the
-- player flip between "In Kill Comedy" and "In monteworks.com" every minute. Now a website's report does
-- nothing while the player's current product is a game that reported in the last 90 seconds (games report
-- every 60): the game keeps them online. Once the game stops, the website's next report takes over.
-- A game always takes over at once, and one website may take over from another.
-- Products that are websites say so (is_website). A new Monteworks site, such as the Arcade, gets it too.

alter table public.products add column is_website boolean not null default false;
update public.products set is_website = true where id = 'monteworks';

create or replace function public.heartbeat(p_product text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles p
  set last_seen_at = now(),
      current_product = (select id from public.products where id = p_product)
  where p.id = auth.uid()
    and not (
      coalesce((select w.is_website from public.products w where w.id = p_product), false)
      and p.current_product is not null
      and p.current_product is distinct from p_product
      and not coalesce((select g.is_website from public.products g where g.id = p.current_product), false)
      and p.last_seen_at > now() - interval '90 seconds'
    );
$$;
