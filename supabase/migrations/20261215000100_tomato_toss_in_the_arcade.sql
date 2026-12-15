-- Tomato Toss moves from monteworks.com to the Monteworks Arcade (15 December 2026), and is played there like the
-- Arcade's other games: on its own page, arcade.monteworks.com/game/tomato-toss, with how to play, your best and
-- the club's top five beside it. Its files go up with the Arcade first; then this.

-- Signing in from inside the game comes back to its signed-in.html, which is at the Arcade now. (The old
-- addresses stay, for a sign-in that was already under way, or a page someone still has open.)
update public.products
  set redirect_uris = redirect_uris || 'https://arcade.monteworks.com/assets/play/tomato-toss/signed-in.html'::text
  where id = 'tomato-toss'
    and not ('https://arcade.monteworks.com/assets/play/tomato-toss/signed-in.html' = any (redirect_uris));

-- Its catalogue row played it on the Kill Comedy page. Only while it still does, so nothing changed in the admin
-- page since then is undone. (score_board is looked up in the Arcade's assets/live/top.html, which knows that
-- Tomato Toss keeps its own scoreboard server.)
update public.arcade_games set
    blurb           = 'Hank’s on stage at the Kill Comedy club, and you’ve got tomatoes. Or bricks. Or foam darts. Break his confidence before his time’s up, or cheer him on first: the higher he gets, the harder he falls.',
    how_to          = array['Pick something from the tray (or press 1 to 7), then click or tap to throw it.',
                            'Knock his confidence down to nothing before his time’s up.',
                            'He blocks with his rule book: go low, or go again quick.',
                            'Swat what he throws back.',
                            'Cheer or clap and he gets cocky. The higher he is, the harder he falls.',
                            'Crack him and the next comic’s on.'],
    play_url        = 'assets/play/tomato-toss/index.html',
    opens_elsewhere = false,
    score_board     = 'tomato-toss',
    best_key        = 'tomato-toss-best',
    updated_at      = now()
  where slug = 'tomato-toss' and opens_elsewhere;
