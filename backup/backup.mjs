// Nightly copy of the live accounts database. Only ever reads it.
// Run by the Windows scheduled task "Accounts Backup"; by hand: npm.cmd run backup
// See README.md for what is in a copy and how to restore one.
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { restoreSql } from './restore-sql.mjs'
import { checkBackup } from './check.mjs'

const PROJECT = 'ydxidjricnnztqxbtdjl'
const ROOT = join(import.meta.dirname, '..')
const MIGRATIONS = join(ROOT, 'supabase', 'migrations')
const CLI = join(import.meta.dirname, 'node_modules', 'supabase', 'dist', 'supabase.js')
const OUT = 'W:\\Accounts Backups'
const LOG = join(OUT, 'backup.log')
const KEEP_DAYS = 30
// The only folders this script ever deletes.
const OURS = /^Accounts (\d{4})-(\d\d)-(\d\d) (\d\d)(\d\d)( unfinished)?$/

// Every table in `public` and `auth` is copied, so new ones are covered, except these:
// codes and half-finished sign-ins that are dead within minutes, and Supabase's own bookkeeping.
const SKIP = [
  'auth.audit_log_entries', 'auth.flow_state', 'auth.mfa_challenges', 'auth.oauth_authorizations',
  'auth.oauth_client_states', 'auth.one_time_tokens', 'auth.saml_relay_states', 'auth.schema_migrations',
  'auth.webauthn_challenges', 'public.auth_handoffs', 'public.game_tickets', 'public.steam_openid_nonces',
]

const TABLES_SQL = `
select n.nspname || '.' || c.relname as name, format('%I.%I', n.nspname, c.relname) as quoted,
  has_table_privilege(c.oid, 'select') as readable,
  (select jsonb_agg(jsonb_build_object('name', a.attname,
     'type', case when tn.nspname = 'pg_catalog' then format_type(a.atttypid, a.atttypmod) else 'text' end) order by a.attnum)
   from pg_attribute a join pg_type ty on ty.oid = a.atttypid join pg_namespace tn on tn.oid = ty.typnamespace
   where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)::text as columns
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'auth') and c.relkind in ('r', 'p') and not c.relispartition
order by 1`

const STATE_SQL = `
select (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) as sees_all_rows,
  (select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations) as migrations,
  (select coalesce(jsonb_object_agg(schemaname || '.' || sequencename, last_value::text), '{}')
     from pg_sequences where schemaname in ('public', 'auth') and last_value is not null)::text as sequences,
  (select count(*) from storage.objects)::text as stored_files`

function query(sql) {
  const run = spawnSync(process.execPath,
    [CLI, 'db', 'query', `--remote=${PROJECT}`, '--read-only', '--output-format', 'json', '--workdir', ROOT, sql],
    { encoding: 'utf8', maxBuffer: 1 << 30, timeout: 5 * 60_000, windowsHide: true })
  if (run.error) throw run.error
  // The output can hold player data, so only the error text goes to the log.
  if (run.status !== 0) throw new Error(`the Supabase tool failed (${run.status}): ${run.stderr.trim().slice(-600)}`)
  const out = JSON.parse(run.stdout)
  const rows = Array.isArray(out) ? out : out.rows
  if (!Array.isArray(rows)) throw new Error('the Supabase tool answered in a shape this script does not know')
  return rows
}

// The one thing this script writes to the live database: a row saying a backup finished, so the
// admin page and the overdue email know (see the backup_health migration). Numbers only.
function recordBackup(folder) {
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
  const total = manifest.tables.reduce((sum, t) => sum + t.rows, 0)
  const accounts = manifest.tables.find((t) => t.name === 'auth.users').rows
  const sql = `select public.backup_record(${Number(manifest.tables.length)}, ${Number(total)}, ${Number(accounts)})`
  const run = spawnSync(process.execPath,
    // --yes: the tool asks before any write to the live project; this one write is the owner's choice (2026-12-12).
    [CLI, 'db', 'query', `--remote=${PROJECT}`, '--yes', '--output-format', 'json', '--workdir', ROOT, sql],
    { encoding: 'utf8', timeout: 2 * 60_000, windowsHide: true })
  if (run.error) throw run.error
  if (run.status !== 0) throw new Error(`the Supabase tool failed (${run.status}): ${run.stderr.trim().slice(-300)}`)
}

const two = (n) => String(n).padStart(2, '0')

function stamp(d) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}`
}

function log(text) {
  appendFileSync(LOG, `${new Date().toISOString()}  ${text}\n`)
  console.log(text)
}

// The copies hold emails and password hashes: only this Windows user, the system and administrators may open them.
function makeFolder() {
  if (existsSync(OUT)) return
  mkdirSync(OUT)
  const run = spawnSync('icacls', [OUT, '/inheritance:r', '/grant:r', `${userInfo().username}:(OI)(CI)F`,
    '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { encoding: 'utf8', windowsHide: true })
  if (run.status !== 0) throw new Error(`could not make ${OUT} private: ${run.stderr}`)
}

function takeBackup() {
  const [state] = query(STATE_SQL)
  // Without this, row level security would quietly leave rows out.
  if (!state.sees_all_rows) throw new Error('the database user cannot see every row')

  const tables = query(TABLES_SQL).filter((t) => !SKIP.includes(t.name))
  const unreadable = tables.filter((t) => !t.readable).map((t) => t.name)
  if (unreadable.length) throw new Error(`cannot read ${unreadable.join(', ')}`)
  for (const need of ['auth.users', 'auth.identities', 'public.profiles', 'public.game_characters'])
    if (!tables.some((t) => t.name === need)) throw new Error(`${need} is missing from the live database`)

  // One statement, so every table is copied as it was at the same moment.
  // Rows stay text all the way through: JavaScript would round large numbers.
  const rows = query(tables.map((t) =>
    `select '${t.name}' as name, (select count(*) from ${t.quoted})::text as n, (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from ${t.quoted} r)::text as data`,
  ).join('\nunion all\n'))
  const byName = new Map(rows.map((r) => [r.name, r]))
  for (const t of tables) {
    const got = byName.get(t.name)
    if (!got || JSON.parse(got.data).length !== Number(got.n)) throw new Error(`${t.name} came back incomplete`)
    t.rows = Number(got.n)
    t.data = got.data
  }
  if (tables.find((t) => t.name === 'auth.users').rows === 0) throw new Error('the live database has no accounts')

  const taken = new Date()
  const final = join(OUT, `Accounts ${stamp(taken)}`)
  const folder = `${final} unfinished`
  if (existsSync(final) || existsSync(folder)) throw new Error('a copy was already taken this minute')
  mkdirSync(join(folder, 'tables'), { recursive: true })
  mkdirSync(join(folder, 'migrations'))

  // The table layout as it is live: only the migrations that have been applied there.
  const files = readdirSync(MIGRATIONS)
  for (const version of state.migrations.split(',')) {
    const file = files.find((f) => f.startsWith(`${version}_`))
    if (!file) throw new Error(`migration ${version} is live but not in ${MIGRATIONS}`)
    copyFileSync(join(MIGRATIONS, file), join(folder, 'migrations', file))
  }

  const manifest = {
    project: PROJECT,
    taken: taken.toISOString(),
    sequences: JSON.parse(state.sequences),
    tables: tables.map((t) => ({ name: t.name, rows: t.rows, columns: JSON.parse(t.columns) })),
  }
  for (const t of tables) writeFileSync(join(folder, 'tables', `${t.name}.json`), t.data)
  writeFileSync(join(folder, 'restore.sql'), restoreSql(manifest, (name) => byName.get(name).data))
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2))
  renameSync(folder, final)

  const total = tables.reduce((sum, t) => sum + t.rows, 0)
  log(`saved ${final} (${tables.length} tables, ${total} rows, ${tables.find((t) => t.name === 'auth.users').rows} accounts)`)
  if (state.stored_files !== '0') log(`WARNING: ${state.stored_files} files in Supabase Storage are not copied`)
  return final
}

// Expired copies are deleted for good (the owner's choice, 2026-12-12), so that
// people who delete their account are gone from every copy after KEEP_DAYS.
function deleteExpired() {
  const limit = Date.now() - KEEP_DAYS * 86_400_000
  for (const entry of readdirSync(OUT, { withFileTypes: true })) {
    const m = entry.isDirectory() && OURS.exec(entry.name)
    if (!m || new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime() >= limit) continue
    rmSync(join(OUT, entry.name), { recursive: true })
    log(`deleted expired ${entry.name}`)
  }
}

function warn(text) {
  // A box on the desktop that stays until it is closed.
  spawnSync('msg', [userInfo().username, '/TIME:86400', `Accounts backup: ${text}\n\nDetails: ${LOG}`], { windowsHide: true })
}

// The PC may have just woken up with no internet yet: three tries, five minutes apart.
async function takeBackupPatiently() {
  for (let left = 2; ; left--) {
    try {
      return takeBackup()
    } catch (e) {
      if (left === 0) throw e
      log(`will try again in 5 minutes: ${e.message}`)
      await new Promise((done) => setTimeout(done, 5 * 60_000))
    }
  }
}

try {
  makeFolder()
  const folder = await takeBackupPatiently()
  deleteExpired()
  try {
    log(`test restore passed (${await checkBackup(folder)} rows compared)`)
  } catch (e) {
    throw new Error(`the copy was saved, but the test restore failed: ${e.message}`)
  }
  // The copy is good either way; a failure here only means the admin page will call it overdue.
  try {
    recordBackup(folder)
    log('told the database this backup finished')
  } catch (e) {
    log(`WARNING: could not tell the database this backup finished: ${e.message}`)
  }
} catch (e) {
  try { log(`FAILED: ${e.message}`) } catch { console.error(e) }
  warn(e.message.slice(0, 300))
  process.exitCode = 1
}
