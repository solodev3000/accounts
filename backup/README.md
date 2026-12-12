# Accounts backup

Copies the live accounts database to `W:\Accounts Backups` every night at 4:30 am, through the Windows
scheduled task **Accounts Backup**. If the PC was off, it runs once the PC is on and you are signed in.
It only reads the live database, except for one row it writes after a good backup to say it finished
(`backup_record`). The admin page (`accounts.monteworks.com/admin`) shows that, and a daily job emails
support@monteworks.com when the last backup is over two days old.

- Copies are kept for 30 days, then deleted for good, so a deleted account is gone from every copy after that.
- Each copy is test-restored in memory straight away and compared row by row.
- If anything fails, a box appears on the desktop (and after two days without a backup, the email above). Every run is in `W:\Accounts Backups\backup.log`.
- The folder is private to this Windows user: copies hold emails, password hashes and sign-in tokens. Don't share them.
- It uses the Supabase sign-in saved on this PC. If that expires: `npx.cmd supabase login`.

## By hand

Run in `W:\Accounts\backup`:

- Back up now: `npm.cmd run backup`
- Check a copy: `npm.cmd run check -- "W:\Accounts Backups\Accounts 2026-12-12 1344"`

After a fresh checkout, run `npm.cmd ci` here first.

## What is in a copy

- `tables/`: one JSON file per table, to look up or recover a single player.
- `migrations/`: the table layout that was live at the time.
- `restore.sql`: puts everything back into an empty project.
- `manifest.json`: when it was taken, and the row counts.

Not in it: the Supabase secrets (`STEAM_WEB_API_KEY`, `STEAM_APP_IDS`), the Google sign-in secret, the email
settings, files in Supabase Storage (there are none today), and short-lived sign-in codes.

## Restoring everything

`restore.sql` refuses to run where accounts already exist, so it can't overwrite the live project.

1. Create a new Supabase project and apply the copy's `migrations/` to it.
2. Run `restore.sql` against it: `npx.cmd supabase db query --remote=<new project ref> -f restore.sql`
3. Set the secrets again, deploy the functions, and push `supabase/config.jsonc`.
4. Point the website and the games at the new project's address and key.

Players with an email or Steam can sign in again. Guests only have the token on their PC, and it changes as
they play, so a guest who played after the copy was taken may not get back in.

The test restore runs on a stand-in database. Steps 1 to 4 have never been done on a real new project.
