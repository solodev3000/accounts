-- Phase 5: diamonds (global), per-product currencies, catalogue, entitlements, capped rewards.
-- Balances only ever change through wallet_apply(), which writes the ledger in the same transaction.

create table public.currencies (
  id         text primary key check (id ~ '^[a-z0-9][a-z0-9_:-]{1,59}$'),
  -- null = global account currency, usable by every product.
  product_id text references public.products (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

alter table public.currencies enable row level security;
create policy "currencies are readable by everyone"
  on public.currencies for select to anon, authenticated using (true);

insert into public.currencies (id, product_id, name) values ('diamonds', null, 'Diamonds');

create table public.wallets (
  user_id     uuid not null references auth.users (id) on delete cascade,
  currency_id text not null references public.currencies (id) on delete cascade,
  balance     bigint not null default 0 check (balance >= 0),
  updated_at  timestamptz not null default now(),
  primary key (user_id, currency_id)
);

alter table public.wallets enable row level security;
create policy "users read their own wallets"
  on public.wallets for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.wallets from anon, authenticated;

create table public.ledger (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references auth.users (id) on delete cascade,
  currency_id     text not null references public.currencies (id) on delete cascade,
  delta           bigint not null check (delta <> 0),
  balance_after   bigint not null,
  reason          text not null check (char_length(reason) <= 100),
  ref             text,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  created_at      timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create index ledger_user_time on public.ledger (user_id, created_at desc);

alter table public.ledger enable row level security;
create policy "users read their own ledger"
  on public.ledger for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.ledger from anon, authenticated;

-- The single place a balance changes. Repeating a call with the same key is a no-op
-- that returns the balance recorded the first time.
create function public.wallet_apply(
  p_user uuid, p_currency text, p_delta bigint, p_reason text, p_key text, p_ref text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance bigint;
begin
  if p_delta = 0 then
    raise exception 'zero_delta' using errcode = '22023';
  end if;

  select balance_after into v_balance
  from public.ledger where user_id = p_user and idempotency_key = p_key;
  if found then
    return v_balance;
  end if;

  insert into public.wallets (user_id, currency_id) values (p_user, p_currency)
  on conflict do nothing;

  update public.wallets
  set balance = balance + p_delta, updated_at = now()
  where user_id = p_user and currency_id = p_currency and balance + p_delta >= 0
  returning balance into v_balance;

  if not found then
    raise exception 'insufficient_funds' using errcode = 'P0001';
  end if;

  insert into public.ledger (user_id, currency_id, delta, balance_after, reason, ref, idempotency_key)
  values (p_user, p_currency, p_delta, v_balance, p_reason, p_ref, p_key);

  return v_balance;
end;
$$;

revoke execute on function public.wallet_apply(uuid, text, bigint, text, text, text)
  from public, anon, authenticated;
grant execute on function public.wallet_apply(uuid, text, bigint, text, text, text) to service_role;

-- Spending is safe to expose: a player can only reduce their own balance.
create function public.spend(p_currency text, p_amount bigint, p_reason text, p_key text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'bad_amount' using errcode = '22023';
  end if;
  return public.wallet_apply(auth.uid(), p_currency, -p_amount, 'spend:' || left(p_reason, 80), p_key);
end;
$$;

revoke execute on function public.spend(text, bigint, text, text) from public, anon;
grant execute on function public.spend(text, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Catalogue and entitlements
-- ---------------------------------------------------------------------------
create table public.skus (
  id              text primary key check (id ~ '^[a-z0-9][a-z0-9_:.-]{1,79}$'),
  product_id      text references public.products (id) on delete cascade,
  kind            text not null check (kind in ('game', 'dlc', 'item', 'currency_pack')),
  name            text not null,
  -- Price in an account currency. Null = cannot be bought with account currency
  -- (granted by a server after a real-money or store purchase instead).
  price_currency  text references public.currencies (id),
  price_amount    bigint check (price_amount > 0),
  -- Currency handed out on purchase (currency packs, bundles).
  grants_currency text references public.currencies (id),
  grants_amount   bigint check (grants_amount > 0),
  -- Repeatable SKUs can be bought many times and leave no entitlement.
  repeatable      boolean not null default false,
  active          boolean not null default true,
  check ((price_currency is null) = (price_amount is null)),
  check ((grants_currency is null) = (grants_amount is null))
);

alter table public.skus enable row level security;
create policy "skus are readable by everyone"
  on public.skus for select to anon, authenticated using (true);

create table public.entitlements (
  user_id    uuid not null references auth.users (id) on delete cascade,
  sku_id     text not null references public.skus (id) on delete cascade,
  source     text not null check (source in ('purchase', 'grant', 'store')),
  granted_at timestamptz not null default now(),
  primary key (user_id, sku_id)
);

alter table public.entitlements enable row level security;
create policy "users read their own entitlements"
  on public.entitlements for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.entitlements from anon, authenticated;

-- Buy a SKU with account currency. Price, grant and entitlement commit together or not at all.
create function public.purchase_sku(p_sku text, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_sku  public.skus;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select * into v_sku from public.skus where id = p_sku and active;
  if not found then
    raise exception 'unknown_sku' using errcode = 'P0001';
  end if;
  if v_sku.price_currency is null then
    raise exception 'not_purchasable' using errcode = 'P0001';
  end if;

  -- Replay of a purchase that already went through.
  if exists (select 1 from public.ledger
             where user_id = v_user and idempotency_key = p_key || ':price') then
    return jsonb_build_object('sku', p_sku, 'replayed', true);
  end if;

  if not v_sku.repeatable and exists (
      select 1 from public.entitlements where user_id = v_user and sku_id = p_sku) then
    raise exception 'already_owned' using errcode = 'P0001';
  end if;

  perform public.wallet_apply(
    v_user, v_sku.price_currency, -v_sku.price_amount, 'purchase', p_key || ':price', p_sku);

  if v_sku.grants_currency is not null then
    perform public.wallet_apply(
      v_user, v_sku.grants_currency, v_sku.grants_amount, 'purchase_grant', p_key || ':grant', p_sku);
  end if;

  if not v_sku.repeatable then
    insert into public.entitlements (user_id, sku_id, source) values (v_user, p_sku, 'purchase');
  end if;

  return jsonb_build_object('sku', p_sku, 'replayed', false);
end;
$$;

revoke execute on function public.purchase_sku(text, text) from public, anon;
grant execute on function public.purchase_sku(text, text) to authenticated;

-- For servers only: hand out a SKU after a verified real-money or store purchase.
create function public.grant_sku(p_user uuid, p_sku text, p_key text, p_source text default 'grant')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sku public.skus;
begin
  select * into v_sku from public.skus where id = p_sku;
  if not found then
    raise exception 'unknown_sku' using errcode = 'P0001';
  end if;

  if v_sku.grants_currency is not null then
    perform public.wallet_apply(
      p_user, v_sku.grants_currency, v_sku.grants_amount, 'grant', p_key || ':grant', p_sku);
  end if;

  if not v_sku.repeatable then
    insert into public.entitlements (user_id, sku_id, source) values (p_user, p_sku, p_source)
    on conflict do nothing;
  end if;
end;
$$;

revoke execute on function public.grant_sku(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.grant_sku(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Rewards: the only way a game client can add currency. Amount, cooldown and
-- daily limit are fixed here, so a modified client can claim early but never more.
-- ---------------------------------------------------------------------------
create table public.rewards (
  id          text primary key check (id ~ '^[a-z0-9][a-z0-9_:.-]{1,79}$'),
  product_id  text not null references public.products (id) on delete cascade,
  currency_id text not null references public.currencies (id) on delete cascade,
  amount      bigint not null check (amount > 0),
  cooldown    interval not null default interval '0',
  daily_limit integer check (daily_limit > 0),
  active      boolean not null default true
);

alter table public.rewards enable row level security;
create policy "rewards are readable by everyone"
  on public.rewards for select to anon, authenticated using (true);

create table public.reward_claims (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  reward_id  text not null references public.rewards (id) on delete cascade,
  claimed_at timestamptz not null default now()
);

create index reward_claims_lookup on public.reward_claims (user_id, reward_id, claimed_at desc);

alter table public.reward_claims enable row level security;
create policy "users read their own reward claims"
  on public.reward_claims for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.reward_claims from anon, authenticated;

create function public.claim_reward(p_reward text, p_key text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_reward  public.rewards;
  v_balance bigint;
  v_last    timestamptz;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select balance_after into v_balance
  from public.ledger where user_id = v_user and idempotency_key = p_key;
  if found then
    return v_balance;
  end if;

  select * into v_reward from public.rewards where id = p_reward and active;
  if not found then
    raise exception 'unknown_reward' using errcode = 'P0001';
  end if;

  -- One claim at a time per player and reward.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_reward, 0));

  select max(claimed_at) into v_last
  from public.reward_claims where user_id = v_user and reward_id = p_reward;
  if v_last is not null and v_last + v_reward.cooldown > now() then
    raise exception 'reward_on_cooldown' using errcode = 'P0001';
  end if;

  if v_reward.daily_limit is not null and (
      select count(*) from public.reward_claims
      where user_id = v_user and reward_id = p_reward
        and claimed_at >= date_trunc('day', now())) >= v_reward.daily_limit then
    raise exception 'reward_limit_reached' using errcode = 'P0001';
  end if;

  insert into public.reward_claims (user_id, reward_id) values (v_user, p_reward);

  return public.wallet_apply(v_user, v_reward.currency_id, v_reward.amount, 'reward', p_key, p_reward);
end;
$$;

revoke execute on function public.claim_reward(text, text) from public, anon;
grant execute on function public.claim_reward(text, text) to authenticated;
