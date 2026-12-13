-- The first two cross-game unlocks (the machinery is in 20261212000500_unlocks.sql):
--
--   played Tomato Toss  ->  owns "Tomato Tosser" in Kill Comedy
--   played Kill Comedy  ->  owns "Comedy Club Regular" in Scary Night
--
-- They are the first items in the database. Neither game does anything with its item yet: it
-- shows under Owned on the account page, and a game can read it like anything else the player
-- owns (entitlements) when it has a use for it. Neither can be bought (no price).
--
-- Nobody is handed anything here. A player gets what they've earned the next time a game sees
-- them for the first time, or the next time anything calls claim_unlocks() for them (the account
-- page does, and Kill Comedy does after sign-in).
--
-- Kill Comedy and Scary Night were added to products by hand, not by a migration, so each part
-- only runs where its products exist. Safe to run twice.

insert into public.skus (id, product_id, kind, name)
select v.id, v.product_id, 'item', v.name
from (values
  ('kill-comedy:tomato-tosser', 'kill-comedy', 'Tomato Tosser'),
  ('scary-night:comedy-club-regular', 'scary-night', 'Comedy Club Regular')
) as v (id, product_id, name)
where exists (select 1 from public.products p where p.id = v.product_id)
on conflict (id) do nothing;

insert into public.unlock_rules (sku_id, requires_product)
select v.sku_id, v.requires_product
from (values
  ('kill-comedy:tomato-tosser', 'tomato-toss'),
  ('scary-night:comedy-club-regular', 'kill-comedy')
) as v (sku_id, requires_product)
where exists (select 1 from public.skus s where s.id = v.sku_id)
  and exists (select 1 from public.products p where p.id = v.requires_product)
  and not exists (
    select 1 from public.unlock_rules r
    where r.sku_id = v.sku_id and r.requires_product = v.requires_product and r.requires_sku is null);
