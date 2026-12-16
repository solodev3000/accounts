-- arcade_games.maker held the name shown as "By ..." on a game someone else had uploaded. With uploads gone
-- (20261217000200) nothing sets or reads it.

alter table public.arcade_games drop column maker;
