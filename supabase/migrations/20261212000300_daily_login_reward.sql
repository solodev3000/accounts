-- A daily reward for visiting your account: 10 diamonds, once a day.
--
-- It is an ordinary reward (see rewards and claim_reward()): the amount and the limit are fixed
-- here, and the account page on accounts.monteworks.com has the button that claims it. A day is a
-- UTC day, the same as every other reward's daily limit. Diamonds can't be given to another
-- account, so making extra accounts to claim more gains nothing.
-- It belongs to the 'monteworks' product (the website); every reward has to belong to one.

insert into public.rewards (id, product_id, currency_id, amount, daily_limit)
values ('monteworks:daily-login', 'monteworks', 'diamonds', 10, 1)
on conflict (id) do nothing;
