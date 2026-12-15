-- The Arcade went from pink and purple to white neon (14 December 2026). The background colour kept for
-- each of its two neon games (shown behind the cover) goes from a near-black purple to a plain near-black.
-- Only where it's still the old colour, so a colour picked in the admin page since then is left alone.
update public.arcade_games set colour = '#121315', updated_at = now()
  where slug = 'neon-heights' and lower(colour) = '#0b0620';
update public.arcade_games set colour = '#09090a', updated_at = now()
  where slug = 'neon-pinball' and lower(colour) = '#07040e';
