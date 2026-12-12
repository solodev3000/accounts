-- Backup health: the database knows when the last nightly backup finished, and says so when
-- they stop.
--
-- The nightly backup runs on the owner's PC (backup/backup.mjs) and only when that PC is on and
-- signed in, so nights can be missed without anyone noticing. After a good backup and test
-- restore the script now calls backup_record(). The admin page shows the last one, and a daily
-- job emails the owner when the last one is more than two days old.
--
-- The email goes out through Resend's API, with a key kept in Supabase Vault under the name
-- 'resend_api_key'. Until the owner stores one there, backup_alert() does nothing but say so.

create table public.backup_runs (
  id          bigint generated always as identity primary key,
  finished_at timestamptz not null default now(),
  tables      integer not null,
  table_rows  bigint not null,
  accounts    integer not null
);

alter table public.backup_runs enable row level security;
revoke all on public.backup_runs from anon, authenticated;

-- Called by the backup script, as the database's owner. Keeps a year of history.
create function public.backup_record(p_tables integer, p_rows bigint, p_accounts integer)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.backup_runs (tables, table_rows, accounts) values (p_tables, p_rows, p_accounts);
  delete from public.backup_runs where finished_at < now() - interval '1 year';
$$;

revoke execute on function public.backup_record(integer, bigint, integer) from public, anon, authenticated;
grant execute on function public.backup_record(integer, bigint, integer) to service_role;

-- The last backup: { finished_at, tables, rows, accounts, hours_ago, stale }, or
-- { finished_at: null, stale: true } when none was ever recorded. Stale means over two days old.
create function public.backup_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'finished_at', r.finished_at, 'tables', r.tables, 'rows', r.table_rows, 'accounts', r.accounts,
      'hours_ago', floor(extract(epoch from now() - r.finished_at) / 3600),
      'stale', r.finished_at < now() - interval '2 days')
    from public.backup_runs r order by r.finished_at desc limit 1),
    jsonb_build_object('finished_at', null, 'stale', true));
$$;

revoke execute on function public.backup_status() from public, anon, authenticated;
grant execute on function public.backup_status() to service_role;

-- Run once a day. Emails the owner when the last backup is stale. Answers what it did:
-- 'fresh', 'sent', or why it could not send ('no_vault', 'no_key', 'no_mailer').
create function public.backup_alert()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status jsonb := public.backup_status();
  v_key    text;
  v_when   text;
begin
  if not (v_status ->> 'stale')::boolean then
    return 'fresh';
  end if;
  if to_regclass('vault.decrypted_secrets') is null then
    return 'no_vault';
  end if;
  if to_regproc('net.http_post') is null then
    return 'no_mailer';
  end if;

  select s.decrypted_secret into v_key from vault.decrypted_secrets s where s.name = 'resend_api_key';
  if v_key is null or v_key = '' then
    return 'no_key';
  end if;

  v_when := case when v_status ->> 'finished_at' is null then 'No backup has ever been recorded.'
                 else 'The last backup finished ' || (v_status ->> 'hours_ago') || ' hours ago ('
                      || to_char((v_status ->> 'finished_at')::timestamptz at time zone 'utc', 'YYYY-MM-DD HH24:MI') || ' UTC).' end;

  perform net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object(
      'from', 'Monteworks <no-reply@monteworks.com>',
      'to', jsonb_build_array('support@monteworks.com'),
      'subject', 'Accounts backup is overdue',
      'text', v_when || E'\n\nThe nightly backup of the Monteworks accounts database runs on your PC at 4:30 am, and only while '
              || E'you are signed in to Windows. Check W:\\Accounts Backups\\backup.log, or run it by hand from '
              || E'W:\\Accounts\\backup with: npm.cmd run backup\n\nThis message is sent once a day until a backup is recorded.'));
  return 'sent';
end;
$$;

revoke execute on function public.backup_alert() from public, anon, authenticated;
grant execute on function public.backup_alert() to service_role;

-- Every day at 23:00 UTC, where pg_cron and pg_net are there (Supabase has them; the test
-- database does not).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    execute 'create extension if not exists pg_net';
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    execute $cron$ select cron.schedule('backup-alert', '0 23 * * *', 'select public.backup_alert()') $cron$;
  end if;
end;
$$;
