-- Games from other people are no longer taken (17 Dec 2026): the upload page (accounts.monteworks.com/games)
-- and its review queue are gone, and Arcade games are added by an admin (admin_arcade_game_save).
--
-- This closes the way in. Nothing is deleted: the arcade_uploads rows, the files in the 'arcade-uploads' bucket
-- and the functions stay, so a game that was approved keeps playing and the whole thing can be opened again by
-- granting these back.

-- Nobody can start a sending, put a file in one, or send one in for review.
revoke execute on function public.arcade_upload_start(jsonb) from authenticated;
revoke execute on function public.arcade_upload_submit(uuid) from authenticated;
revoke execute on function public.arcade_upload_room(text) from authenticated;

-- What was half sent or waiting for review will not be reviewed: it stops being served.
update public.arcade_uploads set status = 'withdrawn' where status in ('uploading', 'pending');

do $storage$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute 'drop policy if exists "makers add files to their own arcade upload" on storage.objects';
end;
$storage$;
