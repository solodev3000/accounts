-- The rest of "games from other people" goes (17 Dec 2026): the sendings, the players' reports about games,
-- and every function and storage rule that served them. 20261217000100 had already closed the way in.
--
-- What stays: arcade_games (with its maker column and "makers can read their own arcade games", both unused
-- now) and everything an admin adds games with. The 'arcade-uploads' bucket and its files were removed through
-- the Storage API the same day, not here (Supabase doesn't allow deleting storage rows in SQL).

do $storage$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute 'drop policy if exists "makers add files to their own arcade upload" on storage.objects';
  execute 'drop policy if exists "makers see their own arcade files" on storage.objects';
  execute 'drop policy if exists "makers clear arcade files that are not in use" on storage.objects';
  execute 'drop policy if exists "arcade files of live and waiting games can be read" on storage.objects';
end;
$storage$;

drop function public.admin_arcade_uploads();
drop function public.admin_arcade_upload_review(uuid, boolean, text);
drop function public.admin_arcade_reports();
drop function public.admin_arcade_report_close(bigint);
drop function public.arcade_report(text, text, text);
drop function public.arcade_upload_withdraw(uuid);
drop function public.arcade_upload_submit(uuid);
drop function public.arcade_upload_start(jsonb);
drop function public.arcade_upload_state(text);
drop function public.arcade_upload_clearable(text);
drop function public.arcade_upload_room(text);
drop function public.arcade_slug(text);
drop function public.arcade_maker_check();
drop function public.arcade_host();

drop table public.arcade_reports;
drop table public.arcade_uploads;
