import { randomBytes } from 'node:crypto'

// Builds restore.sql: puts every copied row back into an EMPTY project that has the migrations applied.
export function restoreSql(manifest, dataOf) {
  const tag = `$b${randomBytes(8).toString('hex')}$`
  const puts = manifest.tables.map((t) =>
    `select pg_temp.put('${t.name}', ${tag}${dataOf(t.name)}${tag}::jsonb);`)
  // Supabase owns the auth sequences, and the test restore's stand-in has none: those may be absent.
  const sequences = Object.entries(manifest.sequences).map(([name, value]) =>
    `select setval(${name.startsWith('auth.') ? `to_regclass('${name}')` : `'${name}'`}, ${value});`)

  return `-- Accounts database as it was at ${manifest.taken}. Holds personal data and sign-in tokens.
-- For a new, empty project with the files in migrations/ applied. It refuses to run where accounts exist.
begin;

do $$ begin
  if exists (select 1 from auth.users) then
    raise exception 'this project already has accounts: restore only into an empty one';
  end if;
end $$;

-- No triggers or foreign key checks while the rows go in.
set local session_replication_role = replica;

create function pg_temp.put(p_table text, p_rows jsonb) returns void language plpgsql as $$
declare
  cols text;
begin
  -- The migrations add a few rows of their own (products, currencies); the copy has them too.
  if p_table like 'public.%' then
    execute format('delete from %s', p_table::regclass);
  end if;
  if jsonb_array_length(p_rows) = 0 then return; end if;
  select string_agg(quote_ident(attname), ', ') into cols
  from pg_attribute
  where attrelid = p_table::regclass and attnum > 0 and not attisdropped and attgenerated = '' and p_rows -> 0 ? attname;
  execute format('insert into %1$s (%2$s) overriding system value select %2$s from jsonb_populate_recordset(null::%1$s, $1)',
    p_table::regclass, cols) using p_rows;
end $$;

${puts.join('\n')}

${sequences.join('\n')}

commit;
`
}
