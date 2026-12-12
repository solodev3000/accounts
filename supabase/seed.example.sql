-- Example of registering one game. Copy, edit the names, and run in the SQL editor.
-- Nothing here runs automatically.

insert into public.products (id, name, redirect_uris) values (
  'my-game', 'My Game',
  array[
    'http://127.0.0.1:*',            -- desktop builds (browser sign-in returns to a local port)
    'mygame://auth',                 -- iOS / Android deep link
    'https://play.example.com/*'     -- WebGL build or a website on another domain
  ]);

-- The game's own soft currency (diamonds already exist and are global).
insert into public.currencies (id, product_id, name) values ('my-game:coins', 'my-game', 'Coins');

-- Earned in play: 50 coins, at most 20 times a day, at least 30 seconds apart.
insert into public.rewards (id, product_id, currency_id, amount, cooldown, daily_limit)
values ('my-game:level-complete', 'my-game', 'my-game:coins', 50, interval '30 seconds', 20);

-- Bought with diamonds, owned forever.
insert into public.skus (id, product_id, kind, name, price_currency, price_amount)
values ('my-game:dlc-1', 'my-game', 'dlc', 'Expansion 1', 'diamonds', 500);

-- Diamonds converted into coins, repeatable.
insert into public.skus (id, product_id, kind, name, price_currency, price_amount,
                         grants_currency, grants_amount, repeatable)
values ('my-game:coins-1000', 'my-game', 'currency_pack', '1000 Coins', 'diamonds', 100,
        'my-game:coins', 1000, true);

-- Sold for real money: no in-account price, so only a server can grant it (grant_sku).
insert into public.skus (id, product_id, kind, name, grants_currency, grants_amount, repeatable)
values ('diamonds-500', null, 'currency_pack', '500 Diamonds', 'diamonds', 500, true);

insert into public.leaderboards (id, product_id, name, sort, min_score, max_score)
values ('my-game:high-score', 'my-game', 'High Score', 'desc', 0, 10000000);
