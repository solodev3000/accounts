-- Neon Heights is taken out of the Monteworks Arcade for good (22 Dec 2026): its entry leaves the catalogue, and
-- Tomato Toss becomes the featured game in its place. Its files and its scoreboard go the same day (the Arcade
-- site and the arcade-scores Worker).

delete from public.arcade_games where slug = 'neon-heights';
update public.arcade_games set featured = true, updated_at = now() where slug = 'tomato-toss';
