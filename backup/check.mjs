// Proves a copy can be restored: builds an empty database in memory, applies the copy's
// migrations and restore.sql, then compares every row with the copy. Touches nothing live.
// By hand: npm.cmd run check -- "W:\Accounts Backups\Accounts 2026-12-12 0430"
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

export async function checkBackup(folder) {
  const read = (...path) => readFileSync(join(folder, ...path), 'utf8')
  const manifest = JSON.parse(read('manifest.json'))
  const db = new PGlite({ extensions: { citext, pgcrypto } })
  try {
    // Minimal stand-in for what Supabase provides (same idea as tests/schema/test.mjs),
    // with the auth tables shaped like the live ones.
    const authTables = manifest.tables.filter((t) => t.name.startsWith('auth.')).map((t) =>
      `create table ${t.name} (${t.columns.map((c) => `"${c.name}" ${c.type}${c.name === 'id' ? ' primary key' : ''}`).join(', ')});`)
    await db.exec(`
      set timezone = 'UTC';
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema auth; create schema extensions;
      create extension pgcrypto with schema extensions;
      grant usage on schema public, auth, extensions to anon, authenticated, service_role;
      ${authTables.join('\n')}
      create function auth.jwt() returns jsonb language sql stable as
        $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;`)
    for (const file of readdirSync(join(folder, 'migrations')).sort()) await db.exec(read('migrations', file))

    await db.exec(read('restore.sql'))

    let rows = 0
    for (const t of manifest.tables) {
      const { rows: [r] } = await db.query(`
        with saved as (select value as v from jsonb_array_elements($1::text::jsonb)),
             restored as (select to_jsonb(x) as v from ${t.name} x)
        select (select count(*) from restored)::int as n,
          (select count(*) from (select v from saved except all select v from restored) a)::int as lost,
          (select count(*) from (select v from restored except all select v from saved) b)::int as extra`,
      [read('tables', `${t.name}.json`)])
      if (r.n !== t.rows || r.lost || r.extra)
        throw new Error(`${t.name}: ${t.rows} rows saved, ${r.n} restored, ${r.lost} lost or changed`)
      rows += r.n
    }
    return rows
  } finally {
    await db.close()
  }
}

if (process.argv[1] === import.meta.filename) {
  const folder = process.argv[2]
  if (!folder) throw new Error('give the backup folder to check')
  console.log(`test restore passed (${await checkBackup(folder)} rows compared)`)
}
