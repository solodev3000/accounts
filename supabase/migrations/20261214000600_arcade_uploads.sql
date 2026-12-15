-- Games other people upload to the Monteworks Arcade (accounts.monteworks.com/games).
--
-- Anyone with a real account may send a game in. One sending is a row of arcade_uploads: what the maker says
-- about the game (name, category, how to play...) and a folder of files in the 'arcade-uploads' storage bucket,
-- named after the row's id. It is 'uploading' while the files go up, 'pending' once sent, and nothing reaches
-- the Arcade until an admin has played it and approved it (accounts.monteworks.com/admin): only then is its
-- arcade_games row made or changed. A new version of a live game is a new sending that waits the same way, so
-- a maker can never change what is public on their own.
--
-- The files are never served from here. A small Cloudflare Worker (W:\Monteworks Arcade\games-server) reads them
-- with the public key and serves them from its own address, away from the accounts and the Arcade, and only
-- inside a frame on those two sites. arcade_host() is that address.
--
-- The storage parts only run where Supabase Storage exists (not in the schema tests' stand-in database).

alter table public.arcade_games
  add column maker text not null default '' check (char_length(maker) <= 40);

-- Makers can see their own games whatever their status (for the plays count on their page).
create policy "makers can read their own arcade games"
  on public.arcade_games for select to authenticated using (owner_id = (select auth.uid()));

-- Where uploaded games are served from. No slash at the end.
create function public.arcade_host()
returns text
language sql
immutable
set search_path = ''
as $$ select 'https://arcade-games.solodev3000.workers.dev'::text $$;

create table public.arcade_uploads (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users (id) on delete cascade,
  -- the game this is (a new version of), or will become
  slug         text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name         text not null check (char_length(name) between 2 and 60),
  blurb        text not null default '' check (char_length(blurb) <= 300),
  how_to       text[] not null default '{}' check (cardinality(how_to) <= 12),
  category     text not null references public.arcade_categories (id),
  tags         text[] not null default '{}' check (cardinality(tags) <= 8),
  phones       boolean not null default false,
  players      text not null default '1 player' check (char_length(players) <= 30),
  -- its picture, a file in the folder (always under _arcade/), or ''
  poster       text not null default '' check (poster = '' or poster ~ '^_arcade/poster\.(jpg|png|webp)$'),
  status       text not null default 'uploading'
                 check (status in ('uploading', 'pending', 'live', 'rejected', 'replaced', 'withdrawn')),
  files        integer not null default 0,
  bytes        bigint not null default 0,
  -- what the reviewer told the maker
  note         text not null default '' check (char_length(note) <= 500),
  created_at   timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_at  timestamptz,
  reviewed_by  uuid
);

create index arcade_uploads_by_owner on public.arcade_uploads (owner_id, created_at desc);
create index arcade_uploads_by_status on public.arcade_uploads (status, submitted_at);
create index arcade_uploads_by_slug on public.arcade_uploads (slug);

alter table public.arcade_uploads enable row level security;
revoke insert, update, delete, truncate on public.arcade_uploads from anon, authenticated;
revoke select on public.arcade_uploads from anon;
create policy "makers can read their own uploads"
  on public.arcade_uploads for select to authenticated using (owner_id = (select auth.uid()));

-- The limits, in one place.
--   files in one game 500 · one game 250 MB · everything one account has stored 600 MB
--   sendings started in a day 8 · waiting for review at once 3
-- (One file is at most 50 MB: the bucket's own limit, below.)

-- The caller's id, or an error unless they are signed in with a real (not guest) account.
create function public.arcade_maker_check()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'sign_in_needed' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

revoke execute on function public.arcade_maker_check() from public, anon, authenticated;

-- "Neon Pinball!" -> "neon-pinball"
create function public.arcade_slug(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g'), '-'), 40);
$$;

revoke execute on function public.arcade_slug(text) from public, anon, authenticated;

-- Starts a sending. p_game: name, category, blurb, how_to[], tags[], phones, players, poster (the picture's
-- ending: 'jpg', 'png', 'webp' or ''), and slug when it is a new version of the caller's own game. Returns the
-- row; its id is the folder the files go in.
create function public.arcade_upload_start(p_game jsonb)
returns public.arcade_uploads
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user   uuid := public.arcade_maker_check();
  v_name   text := btrim(coalesce(p_game ->> 'name', ''));
  v_slug   text := lower(btrim(coalesce(p_game ->> 'slug', '')));
  v_game   public.arcade_games;
  v_poster text := lower(coalesce(p_game ->> 'poster', ''));
  v_how    text[];
  v_tags   text[];
  v_row    public.arcade_uploads;
begin
  if char_length(v_name) not between 2 and 60 then
    raise exception 'bad_name' using errcode = '22023';
  end if;
  if v_poster not in ('', 'jpg', 'png', 'webp') then
    raise exception 'bad_picture' using errcode = '22023';
  end if;

  if v_slug <> '' then
    -- a new version: only of the caller's own game
    select * into v_game from public.arcade_games where slug = v_slug;
    if not found or v_game.owner_id is distinct from v_user then
      raise exception 'not_yours' using errcode = '42501';
    end if;
  else
    v_slug := public.arcade_slug(v_name);
    if v_slug !~ '^[a-z0-9][a-z0-9-]{1,39}$' then
      raise exception 'bad_name' using errcode = '22023';
    end if;
    if exists (select 1 from public.arcade_games g where g.slug = v_slug and g.owner_id is distinct from v_user)
       or exists (select 1 from public.arcade_uploads u
                  where u.slug = v_slug and u.owner_id <> v_user and u.status in ('uploading', 'pending', 'live')) then
      raise exception 'name_taken' using errcode = '23505';
    end if;
  end if;

  if (select count(*) from public.arcade_uploads u where u.owner_id = v_user and u.created_at > now() - interval '1 day') >= 8 then
    raise exception 'too_many_today' using errcode = '54000';
  end if;
  if (select count(*) from public.arcade_uploads u where u.owner_id = v_user and u.status = 'pending' and u.slug <> v_slug) >= 3 then
    raise exception 'too_many_waiting' using errcode = '54000';
  end if;

  select coalesce(array_agg(left(btrim(t), 160)) filter (where btrim(t) <> ''), '{}') into v_how
  from jsonb_array_elements_text(case when jsonb_typeof(p_game -> 'how_to') = 'array' then p_game -> 'how_to' else '[]'::jsonb end) t;
  select coalesce(array_agg(left(btrim(t), 30)) filter (where btrim(t) <> ''), '{}') into v_tags
  from jsonb_array_elements_text(case when jsonb_typeof(p_game -> 'tags') = 'array' then p_game -> 'tags' else '[]'::jsonb end) t;

  -- a sending of this game left half done is given up on
  update public.arcade_uploads set status = 'withdrawn'
  where owner_id = v_user and slug = v_slug and status = 'uploading';

  insert into public.arcade_uploads (owner_id, slug, name, blurb, how_to, category, tags, phones, players, poster)
  values (v_user, v_slug, v_name, left(btrim(coalesce(p_game ->> 'blurb', '')), 300), v_how[1:12],
          coalesce(nullif(p_game ->> 'category', ''), 'arcade'), v_tags[1:8],
          coalesce((p_game ->> 'phones')::boolean, false),
          coalesce(nullif(left(btrim(p_game ->> 'players'), 30), ''), '1 player'),
          case when v_poster = '' then '' else '_arcade/poster.' || v_poster end)
  returning * into v_row;
  return v_row;
end;
$$;

revoke execute on function public.arcade_upload_start(jsonb) from public, anon;
grant execute on function public.arcade_upload_start(jsonb) to authenticated;

-- May the caller put a file with this name in the bucket? The name is "<upload id>/<path inside the game>".
-- Only into their own sending while it is still uploading, only kinds of file a web game is made of, and only
-- while there is room. Used by the bucket's insert policy.
create function public.arcade_upload_room(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id    text := split_part(p_name, '/', 1);
  v_files integer;
  v_bytes bigint;
  v_all   bigint;
begin
  if auth.uid() is null or char_length(p_name) > 300 then return false; end if;
  -- plain names, no hidden files, no climbing out of the folder
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(/[A-Za-z0-9_][A-Za-z0-9._ ()@+-]*)+$' then
    return false;
  end if;
  if lower(p_name) !~ '\.(html|js|mjs|css|json|wasm|png|jpg|jpeg|webp|gif|svg|avif|ico|mp3|ogg|wav|m4a|mp4|webm|woff|woff2|ttf|otf|txt|xml|csv|glb|gltf|bin|data|pck|ktx2|basis|atlas|fnt|unityweb|mem|symbols|br|gz)$' then
    return false;
  end if;
  if not exists (select 1 from public.arcade_uploads u
                 where u.id::text = v_id and u.owner_id = auth.uid() and u.status = 'uploading') then
    return false;
  end if;
  select count(*), coalesce(sum((o.metadata ->> 'size')::bigint), 0) into v_files, v_bytes
  from storage.objects o where o.bucket_id = 'arcade-uploads' and o.name like v_id || '/%';
  if v_files >= 500 or v_bytes >= 250 * 1024 * 1024 then return false; end if;
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) into v_all
  from storage.objects o where o.bucket_id = 'arcade-uploads' and o.owner_id = auth.uid()::text;
  return v_all < 600 * 1024 * 1024;
end;
$$;

revoke execute on function public.arcade_upload_room(text) from public, anon;
grant execute on function public.arcade_upload_room(text) to authenticated;

-- May the caller remove this file? Their own, from a sending that is not public or waiting.
create function public.arcade_upload_clearable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.arcade_uploads u
                 where u.id::text = split_part(p_name, '/', 1) and u.owner_id = auth.uid()
                   and u.status in ('uploading', 'rejected', 'replaced', 'withdrawn'));
$$;

revoke execute on function public.arcade_upload_clearable(text) from public, anon;
grant execute on function public.arcade_upload_clearable(text) to authenticated;

-- What the games server may do with a sending's files: 'live' (anyone may play it), 'pending' (only shown to
-- its maker and the reviewer, on the accounts website), or null (nothing). A game taken down stops being
-- served the same moment.
create function public.arcade_upload_state(p_upload text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when u.status = 'pending' then 'pending'
    when u.status = 'live' and exists (select 1 from public.arcade_games g where g.slug = u.slug and g.status = 'live') then 'live'
  end
  from public.arcade_uploads u where u.id::text = p_upload;
$$;

revoke execute on function public.arcade_upload_state(text) from public;
grant execute on function public.arcade_upload_state(text) to anon, authenticated;

-- The files are up: checks them and puts the sending in the queue. It needs an index.html at the top.
create function public.arcade_upload_submit(p_upload uuid)
returns public.arcade_uploads
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := public.arcade_maker_check();
  v_row   public.arcade_uploads;
  v_files integer;
  v_bytes bigint;
begin
  select * into v_row from public.arcade_uploads where id = p_upload and owner_id = v_user for update;
  if not found or v_row.status <> 'uploading' then
    raise exception 'not_uploading' using errcode = '22023';
  end if;
  select count(*), coalesce(sum((o.metadata ->> 'size')::bigint), 0) into v_files, v_bytes
  from storage.objects o where o.bucket_id = 'arcade-uploads' and o.name like p_upload::text || '/%';
  if not exists (select 1 from storage.objects o
                 where o.bucket_id = 'arcade-uploads' and o.name = p_upload::text || '/index.html') then
    raise exception 'no_index' using errcode = '22023';
  end if;
  if v_row.poster <> '' and not exists (select 1 from storage.objects o
                 where o.bucket_id = 'arcade-uploads' and o.name = p_upload::text || '/' || v_row.poster) then
    raise exception 'no_picture' using errcode = '22023';
  end if;
  if v_files > 500 or v_bytes > 250 * 1024 * 1024 then
    raise exception 'too_big' using errcode = '54000';
  end if;

  -- an older sending of this game still waiting is replaced by this one
  update public.arcade_uploads set status = 'withdrawn'
  where owner_id = v_user and slug = v_row.slug and status = 'pending';
  update public.arcade_uploads
  set status = 'pending', submitted_at = now(), files = v_files, bytes = v_bytes
  where id = p_upload returning * into v_row;
  return v_row;
end;
$$;

revoke execute on function public.arcade_upload_submit(uuid) from public, anon;
grant execute on function public.arcade_upload_submit(uuid) to authenticated;

-- The maker changed their mind (before it was reviewed).
create function public.arcade_upload_withdraw(p_upload uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.arcade_maker_check();
begin
  update public.arcade_uploads set status = 'withdrawn'
  where id = p_upload and owner_id = v_user and status in ('uploading', 'pending');
  if not found then
    raise exception 'not_waiting' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.arcade_upload_withdraw(uuid) from public, anon;
grant execute on function public.arcade_upload_withdraw(uuid) to authenticated;

-- ---------- reports from players ----------

create table public.arcade_reports (
  id         bigint generated always as identity primary key,
  slug       text not null,
  reason     text not null check (reason in ('broken', 'offensive', 'stolen', 'harmful', 'other')),
  detail     text not null default '' check (char_length(detail) <= 500),
  reporter   uuid,
  open       boolean not null default true,
  created_at timestamptz not null default now()
);

create index arcade_reports_open on public.arcade_reports (open, created_at desc);

alter table public.arcade_reports enable row level security;
revoke all on public.arcade_reports from anon, authenticated;

-- Anyone may report a live game. A flood is turned away: 40 open reports on one game, 300 in a day in all.
create function public.arcade_report(p_slug text, p_reason text, p_detail text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.arcade_games g where g.slug = p_slug and g.status = 'live') then
    raise exception 'no_game' using errcode = '22023';
  end if;
  if (select count(*) from public.arcade_reports r where r.slug = p_slug and r.open) >= 40
     or (select count(*) from public.arcade_reports r where r.created_at > now() - interval '1 day') >= 300 then
    return;
  end if;
  insert into public.arcade_reports (slug, reason, detail, reporter)
  values (p_slug, p_reason, left(btrim(coalesce(p_detail, '')), 500), auth.uid());
end;
$$;

revoke execute on function public.arcade_report(text, text, text) from public;
grant execute on function public.arcade_report(text, text, text) to anon, authenticated;

-- ---------- for admins (accounts.monteworks.com/admin) ----------

-- The queue (oldest first), then the last 30 that were reviewed, each with its maker's name.
create function public.admin_arcade_uploads()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  return coalesce((
    select jsonb_agg(row) from (
      select to_jsonb(u) || jsonb_build_object(
               'maker', coalesce(nullif(btrim(p.display_name), ''), p.username::text, 'A player'),
               'username', p.username::text,
               'is_new', not exists (select 1 from public.arcade_games g where g.slug = u.slug),
               'host', public.arcade_host()) as row
      from (
        (select * from public.arcade_uploads where status = 'pending' order by submitted_at limit 100)
        union all
        (select * from public.arcade_uploads where status in ('live', 'rejected', 'replaced') and reviewed_at is not null
         order by reviewed_at desc limit 30)
      ) u
      left join public.profiles p on p.id = u.owner_id
    ) rows), '[]'::jsonb);
end;
$$;

revoke execute on function public.admin_arcade_uploads() from public, anon;
grant execute on function public.admin_arcade_uploads() to authenticated;

-- Approves a waiting game (it goes live on the Arcade, or its new version does) or sends it back with a note.
create function public.admin_arcade_upload_review(p_upload uuid, p_approve boolean, p_note text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.admin_check();
  v_up    public.arcade_uploads;
  v_game  public.arcade_games;
  v_maker text;
  v_base  text;
begin
  select * into v_up from public.arcade_uploads where id = p_upload for update;
  if not found or v_up.status <> 'pending' then
    raise exception 'not_waiting' using errcode = '22023';
  end if;

  if not p_approve then
    update public.arcade_uploads
    set status = 'rejected', note = left(btrim(coalesce(p_note, '')), 500), reviewed_at = now(), reviewed_by = v_admin
    where id = p_upload;
    insert into public.admin_log (admin_id, action, target_user, detail)
    values (v_admin, 'arcade_upload_reject', v_up.owner_id, jsonb_build_object('slug', v_up.slug, 'upload', p_upload));
    return;
  end if;

  select left(coalesce(nullif(btrim(p.display_name), ''), p.username::text, 'A player'), 40) into v_maker
  from public.profiles p where p.id = v_up.owner_id;
  v_maker := coalesce(v_maker, 'A player');
  v_base := public.arcade_host() || '/' || p_upload::text || '/';

  select * into v_game from public.arcade_games where slug = v_up.slug for update;
  if found then
    if v_game.owner_id is distinct from v_up.owner_id then
      raise exception 'not_theirs' using errcode = '42501';
    end if;
    update public.arcade_games set
      name = v_up.name, blurb = v_up.blurb, how_to = v_up.how_to, category = v_up.category, tags = v_up.tags,
      phones = v_up.phones, players = v_up.players, play_url = v_base || 'index.html',
      poster_url = case when v_up.poster = '' then '' else v_base || v_up.poster end,
      maker = v_maker, status = 'live', updated_at = now()
    where slug = v_up.slug;
  else
    insert into public.arcade_games
      (slug, name, blurb, how_to, category, tags, phones, players, play_url, poster_url, maker, owner_id, status)
    values
      (v_up.slug, v_up.name, v_up.blurb, v_up.how_to, v_up.category, v_up.tags, v_up.phones, v_up.players,
       v_base || 'index.html', case when v_up.poster = '' then '' else v_base || v_up.poster end,
       v_maker, v_up.owner_id, 'live');
  end if;

  update public.arcade_uploads set status = 'replaced' where slug = v_up.slug and status = 'live';
  update public.arcade_uploads
  set status = 'live', note = left(btrim(coalesce(p_note, '')), 500), reviewed_at = now(), reviewed_by = v_admin
  where id = p_upload;
  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'arcade_upload_approve', v_up.owner_id, jsonb_build_object('slug', v_up.slug, 'upload', p_upload));
end;
$$;

revoke execute on function public.admin_arcade_upload_review(uuid, boolean, text) from public, anon;
grant execute on function public.admin_arcade_upload_review(uuid, boolean, text) to authenticated;

-- Open reports, newest first, with the game's name.
create function public.admin_arcade_reports()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  return coalesce((
    select jsonb_agg(row) from (
      select jsonb_build_object('id', r.id, 'slug', r.slug, 'name', coalesce(g.name, r.slug), 'reason', r.reason,
                                'detail', r.detail, 'created_at', r.created_at) as row
      from public.arcade_reports r left join public.arcade_games g on g.slug = r.slug
      where r.open order by r.created_at desc limit 100
    ) rows), '[]'::jsonb);
end;
$$;

revoke execute on function public.admin_arcade_reports() from public, anon;
grant execute on function public.admin_arcade_reports() to authenticated;

-- A report was dealt with.
create function public.admin_arcade_report_close(p_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  update public.arcade_reports set open = false where id = p_id;
end;
$$;

revoke execute on function public.admin_arcade_report_close(bigint) from public, anon;
grant execute on function public.admin_arcade_report_close(bigint) to authenticated;

-- ---------- the files (Supabase Storage) ----------

do $storage$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;

  -- not public: files are only read through the policies below. 50 MB a file.
  insert into storage.buckets (id, name, public, file_size_limit)
  values ('arcade-uploads', 'arcade-uploads', false, 52428800)
  on conflict (id) do nothing;

  execute $p$
    create policy "makers add files to their own arcade upload"
      on storage.objects for insert to authenticated
      with check (bucket_id = 'arcade-uploads' and public.arcade_upload_room(name))
  $p$;
  execute $p$
    create policy "makers see their own arcade files"
      on storage.objects for select to authenticated
      using (bucket_id = 'arcade-uploads' and owner_id = (select auth.uid())::text)
  $p$;
  execute $p$
    create policy "makers clear arcade files that are not in use"
      on storage.objects for delete to authenticated
      using (bucket_id = 'arcade-uploads' and owner_id = (select auth.uid())::text and public.arcade_upload_clearable(name))
  $p$;
  -- the games server reads with the public key
  execute $p$
    create policy "arcade files of live and waiting games can be read"
      on storage.objects for select to anon, authenticated
      using (bucket_id = 'arcade-uploads' and public.arcade_upload_state(split_part(name, '/', 1)) is not null)
  $p$;
end;
$storage$;
