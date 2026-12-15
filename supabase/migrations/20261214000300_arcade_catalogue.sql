-- The Monteworks Arcade's games catalogue (arcade.monteworks.com).
--
-- The Arcade's pages list, search and show games from here instead of having each game typed into the page, so
-- it can hold thousands. A game is one row of arcade_games; only rows that are 'live' can be read by visitors
-- (the website reads with the public key, like the products list). Nobody writes to it directly: an admin adds
-- and edits games through the functions at the bottom (accounts.monteworks.com/admin), and uploads by other
-- people will come in the same way later, as 'draft' rows waiting for review (owner_id says whose).
-- Addresses (poster_url, clip_url, play_url) are either whole https addresses or paths inside the Arcade's own
-- website, such as assets/play/neon-pinball/index.html.

create table public.arcade_categories (
  id       text primary key check (id ~ '^[a-z][a-z0-9-]{1,23}$'),
  name     text not null check (char_length(name) between 1 and 30),
  position integer not null default 0
);

alter table public.arcade_categories enable row level security;
revoke insert, update, delete, truncate on public.arcade_categories from anon, authenticated;
create policy "arcade categories are readable by everyone"
  on public.arcade_categories for select to anon, authenticated using (true);

insert into public.arcade_categories (id, name, position) values
  ('arcade', 'Arcade', 1), ('action', 'Action', 2), ('puzzle', 'Puzzle', 3),
  ('sports', 'Sports', 4), ('racing', 'Racing', 5), ('multiplayer', 'Multiplayer', 6);

create table public.arcade_games (
  slug            text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name            text not null check (char_length(name) between 1 and 60),
  -- a line or two for its card and the top of its page
  blurb           text not null default '' check (char_length(blurb) <= 300),
  -- "How to play", a line each
  how_to          text[] not null default '{}' check (cardinality(how_to) <= 12),
  category        text not null references public.arcade_categories (id),
  -- little labels on its card ("5-minute games"); also searched
  tags            text[] not null default '{}' check (cardinality(tags) <= 8),
  poster_url      text not null default '' check (char_length(poster_url) <= 300),
  -- a short animated picture that plays over the poster
  clip_url        text not null default '' check (char_length(clip_url) <= 300),
  -- the game's own page: shown in a frame on its Arcade page, or (opens_elsewhere) where its card leads
  play_url        text not null check (char_length(play_url) between 1 and 300),
  opens_elsewhere boolean not null default false,
  -- behind the game while it loads (#rrggbb), or ''
  colour          text not null default '' check (colour = '' or colour ~ '^#[0-9a-fA-F]{6}$'),
  phones          boolean not null default true,
  players         text not null default '1 player' check (char_length(players) <= 30),
  -- its board on the Arcade's scoreboard server (the game's name there), or '' when it has none
  score_board     text not null default '' check (score_board = '' or score_board ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  -- where the game keeps "your best" in the player's browser (a localStorage key), or ''
  best_key        text not null default '' check (char_length(best_key) <= 60),
  status          text not null default 'draft' check (status in ('draft', 'live', 'hidden')),
  featured        boolean not null default false,
  plays           bigint not null default 0,
  owner_id        uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index arcade_games_by_category on public.arcade_games (status, category, plays desc);
create index arcade_games_by_plays on public.arcade_games (status, plays desc);
create index arcade_games_by_new on public.arcade_games (status, created_at desc);

alter table public.arcade_games enable row level security;
revoke insert, update, delete, truncate on public.arcade_games from anon, authenticated;
create policy "live arcade games are readable by everyone"
  on public.arcade_games for select to anon, authenticated using (status = 'live');

-- A game was opened: one more play (what "Popular" sorts by). Anyone may call it; it only ever adds one to a
-- live game.
create function public.arcade_played(p_slug text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.arcade_games set plays = plays + 1 where slug = p_slug and status = 'live';
$$;

revoke execute on function public.arcade_played(text) from public;
grant execute on function public.arcade_played(text) to anon, authenticated;

-- ---------- for admins (accounts.monteworks.com/admin) ----------

-- Every game, whatever its status, newest first.
create function public.admin_arcade_games()
returns setof public.arcade_games
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  return query select * from public.arcade_games order by created_at desc;
end;
$$;

revoke execute on function public.admin_arcade_games() from public, anon;
grant execute on function public.admin_arcade_games() to authenticated;

-- Adds a game, or changes the one with that slug. p_game holds the columns to set (slug, name and play_url
-- are needed for a new game; the rest keep their defaults, or what they were). Returns the row.
create function public.admin_arcade_game_save(p_game jsonb)
returns public.arcade_games
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.admin_check();
  v_slug  text := lower(btrim(coalesce(p_game ->> 'slug', '')));
  v_old   public.arcade_games;
  v_row   public.arcade_games;
  v_list  text[];
begin
  select * into v_old from public.arcade_games where slug = v_slug;
  if not found then
    insert into public.arcade_games (slug, name, category, play_url)
    values (v_slug, btrim(p_game ->> 'name'), coalesce(p_game ->> 'category', 'arcade'), btrim(p_game ->> 'play_url'));
  end if;

  update public.arcade_games g set
    name            = coalesce(nullif(btrim(p_game ->> 'name'), ''), g.name),
    blurb           = coalesce(btrim(p_game ->> 'blurb'), g.blurb),
    category        = coalesce(p_game ->> 'category', g.category),
    poster_url      = coalesce(btrim(p_game ->> 'poster_url'), g.poster_url),
    clip_url        = coalesce(btrim(p_game ->> 'clip_url'), g.clip_url),
    play_url        = coalesce(nullif(btrim(p_game ->> 'play_url'), ''), g.play_url),
    opens_elsewhere = coalesce((p_game ->> 'opens_elsewhere')::boolean, g.opens_elsewhere),
    colour          = coalesce(btrim(p_game ->> 'colour'), g.colour),
    phones          = coalesce((p_game ->> 'phones')::boolean, g.phones),
    players         = coalesce(btrim(p_game ->> 'players'), g.players),
    score_board     = coalesce(btrim(p_game ->> 'score_board'), g.score_board),
    best_key        = coalesce(btrim(p_game ->> 'best_key'), g.best_key),
    status          = coalesce(p_game ->> 'status', g.status),
    featured        = coalesce((p_game ->> 'featured')::boolean, g.featured),
    updated_at      = now()
  where g.slug = v_slug;

  if p_game ? 'how_to' then
    select coalesce(array_agg(btrim(t)) filter (where btrim(t) <> ''), '{}') into v_list from jsonb_array_elements_text(p_game -> 'how_to') t;
    update public.arcade_games set how_to = v_list where slug = v_slug;
  end if;
  if p_game ? 'tags' then
    select coalesce(array_agg(btrim(t)) filter (where btrim(t) <> ''), '{}') into v_list from jsonb_array_elements_text(p_game -> 'tags') t;
    update public.arcade_games set tags = v_list where slug = v_slug;
  end if;

  select * into v_row from public.arcade_games where slug = v_slug;
  insert into public.admin_log (admin_id, action, detail)
  values (v_admin, case when v_old.slug is null then 'arcade_game_add' else 'arcade_game_edit' end,
          jsonb_build_object('slug', v_slug, 'status', v_row.status));
  return v_row;
end;
$$;

revoke execute on function public.admin_arcade_game_save(jsonb) from public, anon;
grant execute on function public.admin_arcade_game_save(jsonb) to authenticated;

-- ---------- the first three games ----------

insert into public.arcade_games
  (slug, name, blurb, how_to, category, tags, poster_url, clip_url, play_url, opens_elsewhere, colour, phones, players, score_board, best_key, status, featured, created_at)
values
  ('neon-heights', 'Neon Heights',
   'A neon cat climbs a glowing tower, one floor at a time. Run fast to jump high, bounce off the walls and chain big jumps into combos before the tower leaves you behind.',
   array['Run with the arrow keys (or A and D) and jump with Space.',
         'The faster you’re running, the higher you jump.',
         'Jump as you hit a wall to kick off it.',
         'Clear two floors or more in one jump to start a combo, and keep it going.',
         'The tower starts moving at floor 4. Don’t let it leave you behind.',
         'On a phone, use the buttons at the bottom.'],
   'action', array['Quick rounds', 'High scores'],
   'assets/play/neon-heights/poster.jpg', 'assets/clips/neon-heights.webp', 'assets/play/neon-heights/index.html',
   false, '#0b0620', true, '1 player', 'neon-heights', 'neon-heights-best', 'live', true, '2026-12-02 12:00:00+00'),
  ('neon-pinball', 'Neon Pinball',
   'A glowing pinball table. Light N‑E‑O‑N, lock two balls for multiball, and finish five missions to set off Supernova.',
   array['Flippers are Z and / (or the arrow keys). Hold Space to launch.',
         'Light N‑E‑O‑N in the top lanes for a bigger bonus.',
         'Knock down the drop targets, then lock two balls on the ramp for multiball.',
         'Shoot the scoop to start a mission. Finish all five for Supernova.',
         'On a phone, tap the left or right side of the table.'],
   'arcade', array['5-minute games', 'High scores'],
   'assets/play/neon-pinball/poster.jpg', 'assets/clips/neon-pinball.webp', 'assets/play/neon-pinball/index.html',
   false, '#07040e', true, '1 player', 'neon-pinball', 'neon-pinball-best', 'live', false, '2026-12-02 10:00:00+00'),
  ('tomato-toss', 'Tomato Toss',
   'Hank’s on stage at the Kill Comedy club, and you’ve got tomatoes. Break his confidence before his time’s up. It plays on the Kill Comedy page.',
   '{}',
   'arcade', array['1-minute sets', 'High scores'],
   'assets/img/tomato-toss.jpg', 'assets/clips/tomato-toss.webp', 'https://monteworks.com/#tomato-toss',
   true, '#150506', true, '1 player', '', '', 'live', false, '2026-10-31 12:00:00+00');
