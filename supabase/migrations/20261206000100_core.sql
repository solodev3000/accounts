-- Phase 1: profiles, products, platform links, browser hand-off.

create extension if not exists citext with schema extensions;

-- ---------------------------------------------------------------------------
-- Products: every game or website that uses the shared account.
-- ---------------------------------------------------------------------------
create table public.products (
  id            text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name          text not null,
  -- Exact URLs (or prefixes ending in '*') this product may receive a login hand-off on.
  redirect_uris text[] not null default '{}',
  created_at    timestamptz not null default now()
);

alter table public.products enable row level security;

create policy "products are readable by everyone"
  on public.products for select
  to anon, authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- Profiles: the public face of an account. One row per auth user.
-- ---------------------------------------------------------------------------
create table public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  username        extensions.citext unique
                    check (username is null or username ~ '^[A-Za-z0-9_]{3,20}$'),
  display_name    text check (display_name is null or char_length(display_name) between 1 and 32),
  avatar_url      text check (avatar_url is null or char_length(avatar_url) <= 500),
  last_seen_at    timestamptz,
  current_product text references public.products (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles are readable by signed-in users"
  on public.profiles for select
  to authenticated
  using (true);

create policy "users update their own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Only the name fields are editable directly; presence goes through heartbeat().
revoke update on public.profiles from authenticated;
grant update (username, display_name, avatar_url) on public.profiles to authenticated;

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Platform links: store accounts (Steam, ...) attached to an account.
-- Written only by server functions.
-- ---------------------------------------------------------------------------
create table public.platform_links (
  user_id          uuid not null references auth.users (id) on delete cascade,
  platform         text not null check (platform in ('steam')),
  platform_user_id text not null,
  linked_at        timestamptz not null default now(),
  primary key (user_id, platform),
  unique (platform, platform_user_id)
);

alter table public.platform_links enable row level security;

create policy "users read their own platform links"
  on public.platform_links for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke insert, update, delete on public.platform_links from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Browser hand-off: the central login site gives a product a one-time code,
-- which the product swaps (with its PKCE verifier) for its own session.
-- ---------------------------------------------------------------------------
create table public.auth_handoffs (
  code_hash      text primary key,
  user_id        uuid not null references auth.users (id) on delete cascade,
  product_id     text not null references public.products (id) on delete cascade,
  redirect_uri   text not null,
  code_challenge text not null,
  expires_at     timestamptz not null,
  used_at        timestamptz
);

alter table public.auth_handoffs enable row level security;
revoke all on public.auth_handoffs from anon, authenticated;

create function public.redirect_allowed(p_product text, p_redirect_uri text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.products p, unnest(p.redirect_uris) as allowed
    where p.id = p_product
      and (
        allowed = p_redirect_uri
        or (right(allowed, 1) = '*'
            and left(p_redirect_uri, char_length(allowed) - 1) = left(allowed, char_length(allowed) - 1))
      )
  );
$$;

-- Called by the central login site as the signed-in user. Returns the one-time code.
create function public.handoff_create(p_product text, p_redirect_uri text, p_code_challenge text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'guest_accounts_cannot_hand_off' using errcode = '42501';
  end if;
  if p_code_challenge is null or p_code_challenge !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'bad_code_challenge' using errcode = '22023';
  end if;
  if not public.redirect_allowed(p_product, p_redirect_uri) then
    raise exception 'redirect_not_allowed' using errcode = '42501';
  end if;

  v_code := encode(extensions.gen_random_bytes(32), 'hex');

  delete from public.auth_handoffs where expires_at < now() - interval '1 hour';

  insert into public.auth_handoffs (code_hash, user_id, product_id, redirect_uri, code_challenge, expires_at)
  values (
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    v_user, p_product, p_redirect_uri, p_code_challenge,
    now() + interval '2 minutes'
  );

  return v_code;
end;
$$;

revoke execute on function public.handoff_create(text, text, text) from public, anon;
grant execute on function public.handoff_create(text, text, text) to authenticated;

-- Called by the handoff-exchange server function. Marks the code used and returns the user.
create function public.handoff_consume(p_code text, p_code_verifier text, p_redirect_uri text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row       public.auth_handoffs;
  v_challenge text;
begin
  select * into v_row
  from public.auth_handoffs
  where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
  for update;

  if not found or v_row.used_at is not null or v_row.expires_at < now() then
    raise exception 'invalid_code' using errcode = '28000';
  end if;

  -- Burn the code on any attempt, right or wrong.
  update public.auth_handoffs set used_at = now() where code_hash = v_row.code_hash;

  v_challenge := translate(
    rtrim(encode(extensions.digest(p_code_verifier, 'sha256'), 'base64'), '='),
    '+/', '-_');

  if v_challenge <> v_row.code_challenge or v_row.redirect_uri <> p_redirect_uri then
    return null;
  end if;

  return v_row.user_id;
end;
$$;

revoke execute on function public.handoff_consume(text, text, text) from public, anon, authenticated;
grant execute on function public.handoff_consume(text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Presence
-- ---------------------------------------------------------------------------
create function public.heartbeat(p_product text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles
  set last_seen_at = now(),
      current_product = (select id from public.products where id = p_product)
  where id = auth.uid();
$$;

revoke execute on function public.heartbeat(text) from public, anon;
grant execute on function public.heartbeat(text) to authenticated;
