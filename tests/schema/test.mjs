import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";

const root = process.argv[2];
const db = new PGlite({ extensions: { citext, pgcrypto } });

// Minimal stand-in for what Supabase provides.
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema extensions;
  create extension pgcrypto with schema extensions;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false,
    created_at timestamptz not null default now(), last_sign_in_at timestamptz);
  create table auth.sessions (id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade, created_at timestamptz not null default now(),
    updated_at timestamptz, refreshed_at timestamp, not_after timestamptz, user_agent text, ip inet);
  create table auth.identities (id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade, provider text not null,
    identity_data jsonb, created_at timestamptz not null default now());
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);

const dir = join(root, "supabase", "migrations");
for (const f of readdirSync(dir).sort()) {
  await db.exec(readFileSync(join(dir, f), "utf8"));
  console.log("applied", f);
}
await db.exec(readFileSync(join(root, "supabase", "seed.example.sql"), "utf8"));
console.log("applied seed.example.sql");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(cond ? "  ok  " : "  FAIL", name, extra);
};

async function as(role, userId, sql, params = [], anonymous = false) {
  await db.exec("reset role");
  const claims = userId ? JSON.stringify({ sub: userId, is_anonymous: anonymous }) : "";
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims]);
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
}
const fails = async (name, code, fn) => {
  try {
    await fn();
    ok(name, false, "(no error raised)");
  } catch (e) {
    ok(name, String(e.message).includes(code), `-> ${e.message}`);
  }
};

const A = (await db.query("insert into auth.users (email) values ('a@x.test') returning id")).rows[0].id;
const B = (await db.query("insert into auth.users (email) values ('b@x.test') returning id")).rows[0].id;
ok("profiles created by trigger",
  (await db.query("select count(*)::int n from public.profiles")).rows[0].n === 2);

// --- profiles
await as("authenticated", A, "update public.profiles set username = 'Alice' where id = $1", [A]);
await fails("username is unique ignoring case", "duplicate", () =>
  as("authenticated", B, "update public.profiles set username = 'alice' where id = $1", [B]));
const r0 = await as("authenticated", B, "update public.profiles set display_name = 'x' where id = $1", [A]);
ok("cannot edit another profile", r0.affectedRows === 0);
await fails("cannot write presence columns directly", "permission denied", () =>
  as("authenticated", A, "update public.profiles set last_seen_at = now() where id = $1", [A]));
await as("authenticated", A, "select public.heartbeat('my-game')");
ok("heartbeat sets product", (await db.query(
  "select current_product p from public.profiles where id = $1", [A])).rows[0].p === "my-game");

// --- hand-off
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const uri = "http://127.0.0.1:53111/callback";
const code = (await as("authenticated", A,
  "select public.handoff_create('my-game', $1, $2) c", [uri, challenge])).rows[0].c;
ok("handoff code issued", typeof code === "string" && code.length === 64);
await fails("redirect outside allow-list refused", "redirect_not_allowed", () =>
  as("authenticated", A, "select public.handoff_create('my-game', 'https://evil.test/', $1)", [challenge]));
await fails("lookalike host refused", "redirect_not_allowed", () =>
  as("authenticated", A, "select public.handoff_create('my-game', 'https://play.example.com.evil.test/', $1)", [challenge]));
for (const bad of [
  "http://127.0.0.1:1@evil.test/", "http://127.0.0.1:53111@evil.test/callback", "http://127.0.0.1:@evil.test/",
  "http://127.0.0.1:x:y@evil.test/", "http://127.0.0.1:1\\@evil.test/", "http://127.0.0.1:1\t@evil.test/",
  "http://127.0.0.1:1\n@evil.test/", "http://127.0.0.1:1.evil.test/", "http://127.0.0.1:", "http://127.0.0.1:1?@evil.test/",
]) {
  await fails(`port wildcard refuses ${JSON.stringify(bad)}`, "redirect_not_allowed", () =>
    as("authenticated", A, "select public.handoff_create('my-game', $1, $2)", [bad, challenge]));
}
await db.query(`insert into public.products (id, name, redirect_uris) values
  ('loose-game', 'Loose', array['https://loose.test*', 'https://*', 'loose://auth*'])`);
for (const bad of ["https://loose.test.evil.test/", "https://loose.test@evil.test/", "https://evil.test/", "loose://auth.evil"]) {
  await fails(`a wildcard never covers the host: ${bad}`, "redirect_not_allowed", () =>
    as("authenticated", A, "select public.handoff_create('loose-game', $1, $2)", [bad, challenge]));
}
for (const good of ["http://127.0.0.1:5000", "http://127.0.0.1:65535/callback?x=1", "mygame://auth", "https://play.example.com/a/b?c=d"]) {
  ok(`redirect allowed: ${good}`, (await db.query(
    "select public.redirect_allowed('my-game', $1) r", [good])).rows[0].r === true);
}
await fails("guest cannot hand off", "guest_accounts_cannot_hand_off", () =>
  as("authenticated", A, "select public.handoff_create('my-game', $1, $2)", [uri, challenge], true));
await fails("client cannot consume codes", "permission denied", () =>
  as("authenticated", A, "select public.handoff_consume($1, $2, $3)", [code, verifier, uri]));
const u1 = (await as("service_role", null,
  "select public.handoff_consume($1, $2, $3) u", [code, verifier, uri])).rows[0].u;
ok("handoff consumed for right user", u1 === A);
await fails("code is single use", "invalid_code", () =>
  as("service_role", null, "select public.handoff_consume($1, $2, $3)", [code, verifier, uri]));
const code2 = (await as("authenticated", A,
  "select public.handoff_create('my-game', $1, $2) c", [uri, challenge])).rows[0].c;
const u2 = (await as("service_role", null,
  "select public.handoff_consume($1, 'wrong-verifier-wrong-verifier-wrong-verifier-x', $2) u", [code2, uri])).rows[0].u;
ok("wrong verifier gets nothing", u2 === null);
await fails("wrong verifier burns the code", "invalid_code", () =>
  as("service_role", null, "select public.handoff_consume($1, $2, $3)", [code2, verifier, uri]));

// --- economy
await fails("client cannot grant currency", "permission denied", () =>
  as("authenticated", A, "select public.wallet_apply($1, 'diamonds', 1000, 'x', 'key-00000001')", [A]));
await as("service_role", null, "select public.wallet_apply($1, 'diamonds', 1000, 'test', 'key-grant-0001')", [A]);
await as("service_role", null, "select public.wallet_apply($1, 'diamonds', 1000, 'test', 'key-grant-0001')", [A]);
const bal = async (u, c) => (await db.query(
  "select balance::int b from public.wallets where user_id = $1 and currency_id = $2", [u, c])).rows[0]?.b ?? 0;
ok("grant is idempotent", (await bal(A, "diamonds")) === 1000);
await fails("client cannot edit wallet row", "permission denied", () =>
  as("authenticated", A, "update public.wallets set balance = 999999 where user_id = $1", [A]));
ok("other player cannot see wallet", (await as("authenticated", B,
  "select * from public.wallets where user_id = $1", [A])).rows.length === 0);

await as("authenticated", A, "select public.purchase_sku('my-game:dlc-1', 'buy-dlc-00001')");
ok("purchase takes price", (await bal(A, "diamonds")) === 500);
ok("purchase grants entitlement", (await as("authenticated", A,
  "select * from public.entitlements")).rows.length === 1);
const rep = (await as("authenticated", A,
  "select public.purchase_sku('my-game:dlc-1', 'buy-dlc-00001') j")).rows[0].j;
ok("purchase replay charges nothing", rep.replayed === true && (await bal(A, "diamonds")) === 500);
await fails("cannot buy owned item twice", "already_owned", () =>
  as("authenticated", A, "select public.purchase_sku('my-game:dlc-1', 'buy-dlc-00002')"));
await as("authenticated", A, "select public.purchase_sku('my-game:coins-1000', 'buy-coins-0001')");
ok("currency pack converts", (await bal(A, "diamonds")) === 400 && (await bal(A, "my-game:coins")) === 1000);
await fails("real-money sku not buyable in-account", "not_purchasable", () =>
  as("authenticated", A, "select public.purchase_sku('diamonds-500', 'buy-dia-000001')"));
await fails("cannot overspend", "insufficient_funds", () =>
  as("authenticated", A, "select public.spend('diamonds', 401, 'test', 'spend-0000001')"));
await fails("cannot spend negative", "bad_amount", () =>
  as("authenticated", A, "select public.spend('diamonds', -50, 'test', 'spend-0000002')"));
await as("authenticated", A, "select public.spend('diamonds', 400, 'test', 'spend-0000003')");
ok("spend to zero", (await bal(A, "diamonds")) === 0);
await fails("failed purchase leaves no entitlement", "insufficient_funds", () =>
  as("authenticated", B, "select public.purchase_sku('my-game:dlc-1', 'buy-dlc-b-0001')"));
ok("B owns nothing", (await db.query(
  "select count(*)::int n from public.entitlements where user_id = $1", [B])).rows[0].n === 0);
await as("service_role", null, "select public.grant_sku($1, 'diamonds-500', 'stripe-evt-0001', 'store')", [B]);
await as("service_role", null, "select public.grant_sku($1, 'diamonds-500', 'stripe-evt-0001', 'store')", [B]);
ok("server grant is idempotent", (await bal(B, "diamonds")) === 500);

await as("authenticated", A, "select public.claim_reward('my-game:level-complete', 'reward-000001')");
await as("authenticated", A, "select public.claim_reward('my-game:level-complete', 'reward-000001')");
ok("reward pays once per key", (await bal(A, "my-game:coins")) === 1050);
await fails("reward cooldown enforced", "reward_on_cooldown", () =>
  as("authenticated", A, "select public.claim_reward('my-game:level-complete', 'reward-000002')"));
const ledgerSum = (await db.query(
  "select coalesce(sum(delta), 0)::int s from public.ledger where user_id = $1 and currency_id = 'my-game:coins'", [A])).rows[0].s;
ok("ledger sums to balance", ledgerSum === (await bal(A, "my-game:coins")));

// --- saves
const v1 = (await as("authenticated", A,
  "select public.save_put('my-game', 'default', '{\"level\":1}'::jsonb) v")).rows[0].v;
const v2 = (await as("authenticated", A,
  "select public.save_put('my-game', 'default', '{\"level\":2}'::jsonb, 1) v")).rows[0].v;
ok("save versions increase", v1 === 1 && v2 === 2);
await fails("stale save rejected", "save_conflict", () =>
  as("authenticated", A, "select public.save_put('my-game', 'default', '{\"level\":9}'::jsonb, 1)"));
ok("save kept newest", (await as("authenticated", A,
  "select data from public.saves")).rows[0].data.level === 2);
ok("other player cannot read save", (await as("authenticated", B,
  "select * from public.saves")).rows.length === 0);
await fails("client cannot write save row directly", "permission denied", () =>
  as("authenticated", A, "update public.saves set data = '{}'::jsonb"));

// --- social
const s1 = (await as("authenticated", A, "select public.friend_request($1) s", [B])).rows[0].s;
const s2 = (await as("authenticated", B, "select public.friend_request($1) s", [A])).rows[0].s;
ok("mutual request becomes friendship", s1 === "pending" && s2 === "accepted");
const fl = (await as("authenticated", B, "select * from public.friends_list()")).rows;
ok("friends list shows friend online", fl.length === 1 && fl[0].username === "Alice" && fl[0].online === true);
await fails("cannot friend yourself", "bad_target", () =>
  as("authenticated", A, "select public.friend_request($1)", [A]));
await as("authenticated", B, "select public.block_user($1)", [A]);
ok("block removes friendship", (await db.query("select count(*)::int n from public.friendships")).rows[0].n === 0);
await fails("blocked player cannot re-request", "not_allowed", () =>
  as("authenticated", A, "select public.friend_request($1)", [B]));

await as("authenticated", A, "select public.submit_score('my-game:high-score', 100)");
const best = (await as("authenticated", A, "select public.submit_score('my-game:high-score', 50) b")).rows[0].b;
ok("leaderboard keeps best", Number(best) === 100);
await as("authenticated", B, "select public.submit_score('my-game:high-score', 300)");
await fails("out-of-range score refused", "score_out_of_range", () =>
  as("authenticated", A, "select public.submit_score('my-game:high-score', 99999999999)"));
const top = (await as("authenticated", A, "select * from public.leaderboard_top('my-game:high-score')")).rows;
ok("leaderboard ranks", top.length === 2 && top[0].user_id === B && Number(top[0].rank) === 1);
const topF = (await as("authenticated", A, "select * from public.leaderboard_top('my-game:high-score', 50, true)")).rows;
ok("friends-only leaderboard", topF.length === 1 && topF[0].user_id === A);

// --- game tickets
const G = (await db.query("insert into auth.users (is_anonymous) values (true) returning id")).rows[0].id;
await fails("signed-out visitor cannot get a ticket", "permission denied", () =>
  as("anon", null, "select public.game_ticket_create('my-game')"));
await fails("ticket needs a real product", "unknown_product", () =>
  as("authenticated", A, "select public.game_ticket_create('no-such-game')"));
const stale = (await as("authenticated", A, "select public.game_ticket_create('my-game') t")).rows[0].t;
const ticket = (await as("authenticated", A, "select public.game_ticket_create('my-game') t")).rows[0].t;
ok("ticket issued", typeof ticket === "string" && ticket.length === 64 && ticket !== stale);
await fails("asking again cancels the earlier ticket", "invalid_game_ticket", () =>
  as("anon", null, "select public.game_ticket_redeem($1, 'my-game')", [stale]));
await fails("players cannot read the ticket table", "permission denied", () =>
  as("authenticated", A, "select * from public.game_tickets"));
await db.query("insert into public.products (id, name) values ('other-game', 'Other')");
await fails("ticket is bound to its product", "invalid_game_ticket", () =>
  as("anon", null, "select public.game_ticket_redeem($1, 'other-game')", [ticket]));
const who = (await as("anon", null, "select public.game_ticket_redeem($1, 'my-game') j", [ticket])).rows[0].j;
ok("server redeems with only the public key", who.user_id === A && who.is_guest === false);
await fails("ticket works once", "invalid_game_ticket", () =>
  as("anon", null, "select public.game_ticket_redeem($1, 'my-game')", [ticket]));
await fails("garbage ticket refused", "invalid_game_ticket", () =>
  as("anon", null, "select public.game_ticket_redeem('nope', 'my-game')"));
const guestTicket = (await as("authenticated", G, "select public.game_ticket_create('my-game') t", [], true)).rows[0].t;
const guestWho = (await as("anon", null, "select public.game_ticket_redeem($1, 'my-game') j", [guestTicket])).rows[0].j;
ok("guest ticket says guest", guestWho.user_id === G && guestWho.is_guest === true);
const expiring = (await as("authenticated", A, "select public.game_ticket_create('my-game') t")).rows[0].t;
await db.query("update public.game_tickets set expires_at = now() - interval '1 second' where user_id = $1", [A]);
await fails("expired ticket refused", "invalid_game_ticket", () =>
  as("anon", null, "select public.game_ticket_redeem($1, 'my-game')", [expiring]));

// --- game characters
await fails("players cannot register servers", "permission denied", () =>
  as("authenticated", A, "select public.game_server_register('my-game', 'x')"));
const key1 = (await as("service_role", null, "select public.game_server_register('my-game', 'One') k")).rows[0].k;
const key2 = (await as("service_role", null, "select public.game_server_register('my-game', 'Two') k")).rows[0].k;
const otherKey = (await as("service_role", null, "select public.game_server_register('other-game', 'Else') k")).rows[0].k;
ok("server key issued once, only its hash kept", key1.length === 64 && (await db.query(
  "select count(*)::int n from public.game_servers where key_hash = $1", [key1])).rows[0].n === 0);
const newTicket = async (u, guest = false) =>
  (await as("authenticated", u, "select public.game_ticket_create('my-game') t", [], guest)).rows[0].t;
const enter = async (key, t) =>
  (await as("anon", null, "select public.game_character_enter($1, $2, 'my-game') j", [key, t])).rows[0].j;
const saveAnswer = async (key, saves) =>
  (await as("anon", null, "select public.game_characters_save($1, 'my-game', $2::jsonb) j", [key, JSON.stringify(saves)])).rows[0].j;
const save = async (key, saves) => (await saveAnswer(key, saves)).lost;

await fails("no key, no character", "invalid_server_key", async () => enter("0".repeat(64), await newTicket(A)));
await fails("another game's key is no key here", "invalid_server_key", async () => enter(otherKey, await newTicket(A)));
const t1 = await newTicket(A);
await fails("a wrong key leaves the ticket unspent", "invalid_server_key", () => enter("f".repeat(64), t1));
const first = await enter(key1, t1);
ok("first visit makes the character", first.user_id === A && first.is_new === true && first.version === 0
  && first.player_number >= 1000001 && JSON.stringify(first.data) === "{}");
await fails("ticket was spent by entering", "invalid_game_ticket", () => enter(key1, t1));
ok("server saves what it holds", JSON.stringify(await save(key1, [{ user_id: A, data: { cash: 990, id: 18446744073709551615n.toString() } }])) === "[]");
await fails("players cannot write their character", "permission denied", () =>
  as("authenticated", A, "update public.game_characters set data = '{\"cash\":1}'::jsonb"));
ok("player can read their own character", (await as("authenticated", A,
  "select data from public.game_characters")).rows[0].data.cash === 990);
ok("other players cannot", (await as("authenticated", B, "select * from public.game_characters")).rows.length === 0);

const t2 = await newTicket(A);
await fails("held on one server, refused on another", "character_in_use", () => enter(key2, t2));
ok("the refused ticket is still good where they are", (await enter(key1, t2)).version === 1);
ok("a server that doesn't hold it can't save it", JSON.stringify(await save(key2, [{ user_id: A, data: { cash: 5 } }])) === JSON.stringify([A]));
ok("its save changed nothing", (await db.query("select data from public.game_characters where user_id = $1", [A])).rows[0].data.cash === 990);
ok("a touch renews the hold without changing data", JSON.stringify(await save(key1, [{ user_id: A, data: null }])) === "[]"
  && (await db.query("select version::int v from public.game_characters where user_id = $1", [A])).rows[0].v === 1);
await save(key1, [{ user_id: A, data: { cash: 700 }, release: true }]);
const moved = await enter(key2, await newTicket(A));
ok("released: the other server gets the saved character", moved.data.cash === 700 && moved.version === 2 && moved.is_new === false
  && moved.player_number === first.player_number);
await db.query("update public.game_characters set held_until = now() - interval '1 second' where user_id = $1", [A]);
const taken = await enter(key1, await newTicket(A));
ok("a hold that ran out can be taken", taken.data.cash === 700);
ok("the server that went quiet is told it lost the character", JSON.stringify(await save(key2, [{ user_id: A, data: { cash: 1 } }])) === JSON.stringify([A]));
await fails("too many saves at once refused", "bad_saves", () =>
  save(key1, Array.from({ length: 501 }, () => ({ user_id: A, data: null }))));

// import of a character a server kept on disk
const imp = async (key, user, number, data) => (await as("anon", null,
  "select public.game_character_import($1, 'my-game', $2, $3, $4::jsonb) r", [key, user, number, JSON.stringify(data)])).rows[0].r;
ok("import takes a character for an account with none", (await imp(key1, B, 7342779364016128, { cash: 42 })) === true);
ok("import keeps the server's number", (await enter(key1, await newTicket(B))).player_number === 7342779364016128);
ok("import never replaces a saved character", (await imp(key1, A, 55, { cash: 999999 })) === false
  && (await db.query("select data from public.game_characters where user_id = $1", [A])).rows[0].data.cash === 700);
ok("import for nobody is refused quietly", (await imp(key1, "00000000-0000-0000-0000-000000000000", 56, { cash: 1 })) === false);
await fails("import needs a key", "invalid_server_key", () => imp("a".repeat(64), G, 57, { cash: 1 }));

// bans that follow the player
const ban = async (key, user, banned) => (await as("anon", null,
  "select public.game_character_set_ban($1, 'my-game', $2, $3) r", [key, user, banned])).rows[0].r;
await fails("banning needs a key", "invalid_server_key", () => ban("a".repeat(64), A, true));
await fails("another game's key cannot ban here", "invalid_server_key", () => ban(otherKey, A, true));
await fails("players cannot ban", "permission denied", () =>
  as("authenticated", B, "update public.game_characters set banned = true"));
ok("not banned to begin with", (await enter(key1, await newTicket(A))).banned === false);
// A is held by server One; server Two bans them while they play there
ok("a server bans a player another server holds", (await ban(key2, A, true)) === true);
const told = await saveAnswer(key1, [{ user_id: A, data: { cash: 650 } }, { user_id: B, data: null }]);
ok("the server they are on is told at its next save", JSON.stringify(told.banned) === JSON.stringify([A]) && told.lost.length === 0);
ok("that save still landed", (await db.query("select data from public.game_characters where user_id = $1", [A])).rows[0].data.cash === 650);
await save(key1, [{ user_id: A, data: null, release: true }]);
const refused = await enter(key2, await newTicket(A));
ok("banned on every server", refused.banned === true && (await enter(key1, await newTicket(A))).banned === true);
ok("a banned player's character is not held", (await db.query(
  "select held_by from public.game_characters where user_id = $1", [A])).rows[0].held_by === null);
ok("saving cannot lift a ban", (await saveAnswer(key1, [{ user_id: A, data: { cash: 650, isBanned: false } }])).banned.length === 1
  && (await db.query("select banned from public.game_characters where user_id = $1", [A])).rows[0].banned === true);
await save(key1, [{ user_id: A, data: null, release: true }]);
ok("any server can lift it", (await ban(key1, A, false)) === true && (await enter(key2, await newTicket(A))).banned === false);
await save(key2, [{ user_id: A, data: null, release: true }]);
ok("a ban can wait for an account that has not played", (await ban(key1, G, true)) === true
  && (await enter(key1, await newTicket(G, true))).banned === true);
await ban(key1, G, false);
ok("banning nobody is refused quietly", (await ban(key1, "00000000-0000-0000-0000-000000000000", true)) === false);

// progress a server could not send while the database was unreachable
const recover = async (key, user, version, data) => (await as("anon", null,
  "select public.game_character_recover($1, 'my-game', $2, $3, $4::jsonb) r", [key, user, version, JSON.stringify(data)])).rows[0].r;
const stored = async (user) => (await db.query(
  "select data, version::int v, held_by from public.game_characters where user_id = $1", [user])).rows[0];
await enter(key1, await newTicket(A));
const landed = await saveAnswer(key1, [{ user_id: A, data: { cash: 800 } }, { user_id: B, data: null }]);
const knownA = landed.versions[A];
ok("a save tells the server each character's version", knownA === (await stored(A)).v && landed.versions[B] === (await stored(B)).v);
ok("a lost character has no version in the answer", (await saveAnswer(key2, [{ user_id: A, data: { cash: 1 } }])).versions[A] === undefined);
await fails("handing back needs a key", "invalid_server_key", () => recover("a".repeat(64), A, knownA, { cash: 850 }));
await fails("another game's key cannot hand back here", "invalid_server_key", () => recover(otherKey, A, knownA, { cash: 850 }));
await fails("handing back needs a character", "bad_character", () => recover(key1, A, knownA, [1]));
ok("a server hands back what it could not send", (await recover(key1, A, knownA, { cash: 850 })) === knownA + 1
  && (await stored(A)).data.cash === 850);
ok("handing back leaves the hold alone", (await stored(A)).held_by !== null);
ok("the same copy is not taken twice", (await recover(key1, A, knownA, { cash: 1 })) === 0 && (await stored(A)).data.cash === 850);
ok("another server cannot hand back a held character", (await recover(key2, A, knownA + 1, { cash: 2 })) === 0);
// the hold runs out, another server plays and saves: the first server's old copy is refused
await db.query("update public.game_characters set held_until = now() - interval '1 second' where user_id = $1", [A]);
await enter(key2, await newTicket(A));
await save(key2, [{ user_id: A, data: { cash: 900 }, release: true }]);
ok("a copy older than another server's save is refused", (await recover(key1, A, knownA + 1, { cash: 3 })) === 0
  && (await stored(A)).data.cash === 900);
ok("a character nobody holds can be handed back", (await recover(key1, A, (await stored(A)).v, { cash: 950 })) > 0
  && (await stored(A)).data.cash === 950 && (await stored(A)).held_by === null);
ok("handing back for nobody is refused quietly", (await recover(key1, "00000000-0000-0000-0000-000000000000", 0, { cash: 1 })) === 0);

// bans by player number, for a server that has no record of the player
const banNo = async (key, number, banned) => (await as("anon", null,
  "select public.game_character_set_ban_by_number($1, 'my-game', $2, $3) r", [key, number, banned])).rows[0].r;
const numberA = first.player_number;
await fails("banning by number needs a key", "invalid_server_key", () => banNo("a".repeat(64), numberA, true));
await fails("another game's key cannot ban by number here", "invalid_server_key", () => banNo(otherKey, numberA, true));
ok("a server bans a player by number", (await banNo(key2, numberA, true)) === true
  && (await enter(key1, await newTicket(A))).banned === true);
ok("and lifts the ban by number", (await banNo(key2, numberA, false)) === true
  && (await db.query("select banned, banned_by from public.game_characters where user_id = $1", [A])).rows[0].banned === false);
ok("a number nobody has is refused quietly", (await banNo(key1, 5, true)) === false);

// tickets tied to the server they were made for
const ticketFor = async (u, server) =>
  (await as("authenticated", u, "select public.game_ticket_create('my-game', $1) t", [server])).rows[0].t;
const enterFrom = async (key, t, local) =>
  (await as("anon", null, "select public.game_character_enter($1, $2, 'my-game', $3) j", [key, t, local])).rows[0].j;
const setAddresses = async (role, name, addresses) => (await as(role, null,
  "select public.game_server_set_addresses('my-game', $1, $2::text[]) n", [name, addresses])).rows[0].n;
const letGo = (key) => save(key, [{ user_id: A, data: null, release: true }]);
ok("a server with no addresses takes any ticket, and says it wasn't checked",
  (await enter(key1, await ticketFor(A, "anywhere.example.net:7777"))).address_checked === false);
await letGo(key1);
await fails("players cannot set a server's addresses", "permission denied", () =>
  setAddresses("authenticated", "One", ["evil.example.net:7777"]));
await fails("an address needs a port", "bad_address", () => setAddresses("service_role", "One", ["play.example.com"]));
ok("the owner records a server's addresses", (await setAddresses("service_role", "One",
  [" Play.Example.com:7777 ", "play.example.com:7770", ""])) === 1
  && JSON.stringify((await db.query("select addresses from public.game_servers where name = 'One'")).rows[0].addresses.sort())
    === JSON.stringify(["play.example.com:7770", "play.example.com:7777"]));
ok("a server that isn't there changes nothing", (await setAddresses("service_role", "Nobody", ["a.example.com:1"])) === 0);
const mine = await enter(key1, await ticketFor(A, "PLAY.example.com:7777"));
ok("a ticket made for the server's address is taken", mine.user_id === A && mine.address_checked === true);
ok("so is one for its other address", (await enter(key1, await ticketFor(A, "play.example.com:7770"))).user_id === A);
const relayed = await ticketFor(A, "evil.example.net:7777");
await fails("a ticket made for another server is refused", "ticket_for_another_server", () => enter(key1, relayed));
await fails("saying the player is local doesn't change that", "ticket_for_another_server", () => enterFrom(key1, relayed, true));
ok("the refused ticket is not spent", (await as("anon", null,
  "select public.game_ticket_redeem($1, 'my-game') j", [relayed])).rows[0].j.user_id === A);
await fails("a ticket made for no server is refused", "ticket_for_another_server", async () => enter(key1, await newTicket(A)));
const local = await ticketFor(A, "127.0.0.1:7777");
await fails("a local ticket from somewhere else is refused", "ticket_for_another_server", () => enter(key1, local));
ok("a local ticket from the server's own machine is taken", (await enterFrom(key1, local, true)).user_id === A);
await fails("an unknown ticket is still just invalid", "invalid_game_ticket", () => enter(key1, "0".repeat(64)));
await letGo(key1);
ok("a server without addresses still takes a ticket made for elsewhere",
  (await enter(key2, await ticketFor(A, "play.example.com:7777"))).address_checked === false);
await letGo(key2);
await fails("players cannot read which address a ticket is for", "permission denied", () =>
  as("authenticated", A, "select server from public.game_tickets"));

await db.query("update public.game_servers set active = false where name = 'Two'");
await fails("a switched-off server key stops working", "invalid_server_key", async () => enter(key2, await newTicket(G, true)));

await fails("signed-out visitor cannot call rpc", "permission denied", () =>
  as("anon", null, "select public.spend('diamonds', 1, 'x', 'anon-key-0001')"));

// --- presence is for friends
for (const column of ["last_seen_at", "current_product", "updated_at"]) {
  await fails(`players cannot read ${column}`, "permission denied", () =>
    as("authenticated", B, `select ${column} from public.profiles where id = $1`, [A]));
}
ok("players can still read names", (await as("authenticated", B,
  "select id, username, display_name, avatar_url, created_at from public.profiles where username = 'Alice'")).rows[0]?.id === A);
ok("own name can still be changed", (await as("authenticated", A,
  "update public.profiles set display_name = 'Al' where id = $1 returning id, display_name", [A])).rows[0].display_name === "Al");

// --- deleting an account
const deleteAs = async (user, session) => {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: user, session_id: session })]);
  await db.exec("set role authenticated");
  try {
    return await db.query("select public.account_delete()");
  } finally {
    await db.exec("reset role");
  }
};
const signIn = async (user, age) => (await db.query(
  "insert into auth.sessions (user_id, created_at) values ($1, now() - $2::interval) returning id", [user, age])).rows[0].id;
const userExists = async (user) => (await db.query("select 1 from auth.users where id = $1", [user])).rows.length === 1;
const userCount = async () => (await db.query("select count(*)::int n from auth.users")).rows[0].n;

const D = (await db.query("insert into auth.users (email) values ('d@x.test') returning id")).rows[0].id;
const E = (await db.query("insert into auth.users (email) values ('e@x.test') returning id")).rows[0].id;
await db.query("select public.wallet_apply($1, 'diamonds', 5, 'test', 'key-delete-0001')", [D]);
await as("authenticated", D, "select public.save_put('my-game', 'default', '{}'::jsonb)");
await as("authenticated", D, "select public.friend_request($1)", [E]);
await as("authenticated", D, "select public.block_user($1)", [A]);
await db.query("insert into public.game_characters (product_id, user_id, banned, banned_at, banned_until) values ('my-game', $1, true, now(), now() + interval '3 days')", [D]);

await fails("signed-out visitor cannot delete", "permission denied", () =>
  as("anon", null, "select public.account_delete()"));
const oldSession = await signIn(D, "16 minutes");
const othersSession = await signIn(E, "1 minute");
await fails("an old sign-in cannot delete", "sign_in_again", () => deleteAs(D, oldSession));
await fails("someone else's session does not count", "sign_in_again", () => deleteAs(D, othersSession));
await fails("no session does not count", "sign_in_again", () => deleteAs(D, undefined));
ok("refused deletes change nothing", await userExists(D));

const usersBefore = await userCount();
await deleteAs(D, await signIn(D, "1 minute"));
ok("a fresh sign-in deletes only that account", !(await userExists(D)) && (await userCount()) === usersBefore - 1);
const left = [];
for (const { t, c } of (await db.query(
  `select c.table_name t, c.column_name c
   from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
   where c.table_schema = 'public' and c.data_type = 'uuid' and t.table_type = 'BASE TABLE'`)).rows) {
  if ((await db.query(`select 1 from public."${t}" where "${c}" = $1`, [D])).rows.length) left.push(`${t}.${c}`);
}
ok("nothing of the account is left in any table", left.length === 0, left.join(", "));
await deleteAs(D, undefined);
ok("deleting twice is harmless", (await userCount()) === usersBefore - 1);
const G2 = (await db.query("insert into auth.users (is_anonymous) values (true) returning id")).rows[0].id;
await deleteAs(G2, undefined);
ok("a guest can delete without signing in again", !(await userExists(G2)));

// --- hand-off sessions
const asSession = async (user, session, sql, params = [], anonymous = false) => {
  await db.query("select set_config('request.jwt.claims', $1, false)",
    [JSON.stringify({ sub: user, session_id: session, is_anonymous: anonymous })]);
  await db.exec("set role authenticated");
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
};
const H = (await db.query("insert into auth.users (email) values ('h@x.test') returning id")).rows[0].id;
const stolen = await signIn(H, "3 days");
const hCode = (await asSession(H, stolen,
  "select public.handoff_create('my-game', $1, $2) c", [uri, challenge])).rows[0].c;
const redeemed = (await as("service_role", null,
  "select public.handoff_redeem($1, $2, $3) w", [hCode, verifier, uri])).rows[0].w;
ok("redeeming says who and for which product", redeemed.user_id === H && redeemed.product_id === "my-game");
await fails("a redeemed code is spent", "invalid_code", () =>
  as("service_role", null, "select public.handoff_redeem($1, $2, $3)", [hCode, verifier, uri]));
await fails("a client cannot redeem codes", "permission denied", () =>
  as("authenticated", H, "select public.handoff_redeem($1, $2, $3)", [hCode, verifier, uri]));

const handed = await signIn(H, "0 minutes");
await fails("a client cannot mark sessions", "permission denied", () =>
  asSession(H, handed, "select public.handoff_session_mark($1, $2, 'my-game')", [handed, H]));
await fails("someone else's session cannot be marked", "unknown_session", () =>
  as("service_role", null, "select public.handoff_session_mark($1, $2, 'my-game')", [handed, A]));
await as("service_role", null, "select public.handoff_session_mark($1, $2, 'my-game')", [handed, H]);
ok("a marked session counts as older than a day", (await db.query(
  "select created_at < now() - interval '24 hours' o from auth.sessions where id = $1", [handed])).rows[0].o === true);
ok("a session knows it came from a hand-off", (await asSession(H, handed,
  "select public.is_handoff_session() h")).rows[0].h === true);
ok("an ordinary session does not", (await asSession(H, stolen,
  "select public.is_handoff_session() h")).rows[0].h === false);
await fails("a hand-off session cannot delete the account", "sign_in_again", () => deleteAs(H, handed));
// Even if the session's start had not been moved back
await db.query("update auth.sessions set created_at = now() where id = $1", [handed]);
await fails("... whatever its age", "sign_in_again", () => deleteAs(H, handed));
await fails("a hand-off session cannot hand off again", "sign_in_again", () =>
  asSession(H, handed, "select public.handoff_create('my-game', $1, $2)", [uri, challenge]));
await fails("clients cannot read the marks", "permission denied", () =>
  asSession(H, handed, "select * from public.handoff_sessions"));
ok("the hand-off session still plays", typeof (await asSession(H, handed,
  "select public.game_ticket_create('my-game') t")).rows[0].t === "string");
ok("the account is still there", await userExists(H));
await db.query("delete from auth.sessions where id = $1", [handed]);
await db.query("update public.handoff_sessions set created_at = now() - interval '2 days' where session_id = $1", [handed]);
const handed2 = await signIn(H, "0 minutes");
await as("service_role", null, "select public.handoff_session_mark($1, $2, 'my-game')", [handed2, H]);
ok("marks of ended sessions are cleared", (await db.query(
  "select count(*)::int n from public.handoff_sessions where user_id = $1", [H])).rows[0].n === 1);

// --- guests: smaller saves
const G3 = (await db.query("insert into auth.users (is_anonymous) values (true) returning id")).rows[0].id;
const guestSave = (slot, data) => as("authenticated", G3,
  "select public.save_put('my-game', $1, $2::jsonb)", [slot, data], true);
for (const slot of ["a", "b", "c"]) await guestSave(slot, "{}");
await fails("a guest has three save slots", "too_many_slots", () => guestSave("d", "{}"));
ok("a guest can still overwrite a slot", (await guestSave("a", '{"x":1}')).rows.length === 1);
const big = JSON.stringify({ x: "y".repeat(300000) });
await fails("a guest save over 256 KB is refused", "save_too_large", () => guestSave("a", big));
ok("a member can save that much", (await as("authenticated", A,
  "select public.save_put('my-game', 'big', $1::jsonb) v", [big])).rows[0].v === 1);
for (let i = 0; i < 8; i++) await as("authenticated", A, "select public.save_put('my-game', $1, '{}'::jsonb)", [`m${i}`]);
await fails("a member has ten save slots", "too_many_slots", () =>
  as("authenticated", A, "select public.save_put('my-game', 'eleventh', '{}'::jsonb)"));

// --- guests: unused accounts are deleted
const guest = async (age) => (await db.query(
  "insert into auth.users (is_anonymous, created_at) values (true, now() - $1::interval) returning id", [age])).rows[0].id;
const idle = await guest("200 days");
const recent = await guest("10 days");
const seen = await guest("200 days");
const playing = await guest("200 days");
const refreshed = await guest("200 days");
const oldMember = (await db.query(
  "insert into auth.users (email, created_at) values ('old@x.test', now() - interval '900 days') returning id")).rows[0].id;
await db.query("update public.profiles set last_seen_at = now() - interval '5 days' where id = $1", [seen]);
await db.query("insert into public.game_characters (product_id, user_id) values ('my-game', $1)", [playing]);
await db.query("insert into auth.sessions (user_id, created_at, updated_at) values ($1, now() - interval '200 days', now() - interval '1 day')", [refreshed]);
await fails("a client cannot purge guests", "permission denied", () =>
  as("authenticated", A, "select public.guests_purge(90)"));
await fails("the purge refuses a short age", "bad_days", () =>
  as("service_role", null, "select public.guests_purge(1)"));
const purged = (await as("service_role", null, "select public.guests_purge(90) n")).rows[0].n;
ok("only the unused guest is deleted", purged === 1 && !(await userExists(idle)), `(${purged})`);
ok("guests in use and members are kept",
  (await userExists(recent)) && (await userExists(seen)) && (await userExists(playing))
  && (await userExists(refreshed)) && (await userExists(oldMember)) && (await userExists(G3)));

// --- rewards need a limit
await fails("a reward needs a cooldown or a daily limit", "rewards_limited", () => db.query(
  "insert into public.rewards (id, product_id, currency_id, amount) values ('my-game:free', 'my-game', 'my-game:coins', 5)"));
ok("a daily limit alone is enough", (await db.query(
  `insert into public.rewards (id, product_id, currency_id, amount, daily_limit)
   values ('my-game:daily', 'my-game', 'my-game:coins', 5, 1) returning id`)).rows.length === 1);
await db.exec("alter table public.rewards disable trigger all; alter table public.rewards drop constraint rewards_limited");
await db.query("insert into public.rewards (id, product_id, currency_id, amount) values ('my-game:legacy', 'my-game', 'my-game:coins', 5)");
await fails("a stored reward with no limit cannot be claimed", "reward_has_no_limit", () =>
  as("authenticated", A, "select public.claim_reward('my-game:legacy', 'reward-legacy-1')"));

// --- switching a server key off
const setActive = (role, name, active) => as(role, null,
  "select public.game_server_set_active('my-game', $1, $2) n", [name, active]);
const offKey = (await as("service_role", null, "select public.game_server_register('my-game', 'Leaky') k")).rows[0].k;
const banAs = (key) => as("anon", null,
  "select public.game_character_set_ban($1, 'my-game', $2, false) b", [key, A]);
ok("the key works while it is on", (await banAs(offKey)).rows[0].b === true);
const leakyId = (await db.query("select id from public.game_servers where name = 'Leaky'")).rows[0].id;
await db.query(`update public.game_characters set held_by = $1, held_until = now() + interval '90 seconds'
                where product_id = 'my-game' and user_id = $2`, [leakyId, A]);
await fails("a client cannot switch a server off", "permission denied", () => setActive("authenticated", "Leaky", false));
ok("the owner switches it off", (await setActive("service_role", "Leaky", false)).rows[0].n === 1);
await fails("a switched-off key is refused", "invalid_server_key", () => banAs(offKey));
ok("the characters it held are let go", (await db.query(
  "select held_by from public.game_characters where product_id = 'my-game' and user_id = $1", [A])).rows[0].held_by === null);
ok("a server that isn't there changes nothing", (await setActive("service_role", "Nobody", false)).rows[0].n === 0);
ok("and it can be switched back on", (await setActive("service_role", "Leaky", true)).rows[0].n === 1
  && (await banAs(offKey)).rows[0].b === true);

// --- Steam OpenID nonces (website "Sign in through Steam")
const claimNonce = (role, nonce) =>
  as(role, null, "select public.steam_openid_nonce_claim($1) c", [nonce]).then((r) => r.rows[0].c);
const steamNonce = "2026-12-10T12:00:00Zabc123";
ok("a new Steam nonce is claimed", (await claimNonce("service_role", steamNonce)) === true);
ok("the same Steam nonce is refused the second time", (await claimNonce("service_role", steamNonce)) === false);
ok("an empty Steam nonce is refused", (await claimNonce("service_role", "")) === false);
ok("an over-long Steam nonce is refused", (await claimNonce("service_role", "x".repeat(256))) === false);
await fails("a visitor cannot claim Steam nonces", "permission denied", () => claimNonce("anon", "2026-12-10T12:00:01Zz"));
await fails("a member cannot claim Steam nonces", "permission denied", () =>
  as("authenticated", A, "select public.steam_openid_nonce_claim('2026-12-10T12:00:02Zz')"));
await fails("a member cannot read Steam nonces", "permission denied", () =>
  as("authenticated", A, "select * from public.steam_openid_nonces"));
await db.query("update public.steam_openid_nonces set used_at = now() - interval '2 hours' where nonce = $1", [steamNonce]);
await claimNonce("service_role", "2026-12-10T12:00:03Zfresh");
ok("old Steam nonces are cleared out", (await db.query(
  "select count(*)::int n from public.steam_openid_nonces where nonce = $1", [steamNonce])).rows[0].n === 0);

// --- Tomato Toss's board (monteworks.com)
const tossChallenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
const tossPage = "https://monteworks.com/assets/play/tomato-toss/signed-in.html";
ok("Tomato Toss signs in on its own page", typeof (await as("authenticated", A,
  "select public.handoff_create('tomato-toss', $1, $2) c", [tossPage, tossChallenge])).rows[0].c === "string");
ok("and on www too", (await db.query("select public.redirect_allowed('tomato-toss', $1) r",
  ["https://www.monteworks.com/assets/play/tomato-toss/signed-in.html"])).rows[0].r === true);
// (it moved to the Arcade on 15 December 2026)
ok("and at the Arcade, where it's played now", typeof (await as("authenticated", A,
  "select public.handoff_create('tomato-toss', $1, $2) c", ["https://arcade.monteworks.com/assets/play/tomato-toss/signed-in.html", tossChallenge])).rows[0].c === "string");
const tossRow = (await as("anon", null, "select * from public.arcade_games where slug = 'tomato-toss'")).rows[0];
ok("the Arcade plays it on its own page", tossRow.play_url === "assets/play/tomato-toss/index.html" && tossRow.opens_elsewhere === false
  && tossRow.score_board === "tomato-toss" && tossRow.best_key === "tomato-toss-best" && tossRow.how_to.length === 6);
for (const bad of ["https://monteworks.com/", "https://monteworks.com/assets/play/tomato-toss/signed-in.html?x=1",
  "https://monteworks.com.evil.test/assets/play/tomato-toss/signed-in.html", "http://127.0.0.1:8090/assets/play/tomato-toss/signed-in.html"]) {
  await fails(`Tomato Toss refuses ${bad}`, "redirect_not_allowed", () =>
    as("authenticated", A, "select public.handoff_create('tomato-toss', $1, $2)", [bad, tossChallenge]));
}
const tossTicket = (await as("authenticated", A, "select public.game_ticket_create('tomato-toss') t")).rows[0].t;
const tossWho = (await as("anon", null, "select public.game_ticket_redeem($1, 'tomato-toss') w", [tossTicket])).rows[0].w;
ok("the scoreboard learns the account from a Tomato Toss ticket", tossWho.user_id === A && tossWho.is_guest === false);
await as("authenticated", A, "update public.profiles set display_name = 'Alice Tosser' where id = $1", [A]);
const gone = "00000000-0000-4000-8000-000000000000";
const named = (await as("anon", null, "select * from public.scoreboard_names($1::uuid[])", [[A, B, gone]])).rows;
const alice = named.find((n) => n.id === A);
ok("scoreboard names come back for accounts", named.length === 2 && alice?.username === "Alice"
  && alice?.display_name === "Alice Tosser" && alice?.is_guest === false);
ok("an account that's gone isn't returned", !named.some((n) => n.id === gone));
const many = Array.from({ length: 250 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
await db.query("insert into auth.users (id, email) select unnest($1::uuid[]), null", [many]);
ok("at most 200 ids a call", (await as("anon", null,
  "select count(*)::int n from public.scoreboard_names($1::uuid[])", [many])).rows[0].n === 200);
await fails("names can't be written through it", "permission denied", () =>
  as("anon", null, "update public.profiles set display_name = 'x' where id = $1", [A]));

// --- the Monteworks website (monteworks.com)
const sitePage = "https://monteworks.com/assets/live/signed-in.html";
ok("the website signs in on its own page", typeof (await as("authenticated", A,
  "select public.handoff_create('monteworks', $1, $2) c", [sitePage, tossChallenge])).rows[0].c === "string");
for (const bad of ["https://monteworks.com/assets/play/tomato-toss/signed-in.html", "https://monteworks.com/assets/live/top.html",
  "https://evil.test/assets/live/signed-in.html"]) {
  await fails(`the website refuses ${bad}`, "redirect_not_allowed", () =>
    as("authenticated", A, "select public.handoff_create('monteworks', $1, $2)", [bad, tossChallenge]));
}
const W1 = (await db.query("insert into auth.users (email) values ('w1@x.test') returning id")).rows[0].id;
const W2 = (await db.query("insert into auth.users (email) values ('w2@x.test') returning id")).rows[0].id;
await as("authenticated", W2, "select public.heartbeat('monteworks')");
await as("authenticated", W1, "select public.friend_request($1)", [W2]);
await as("authenticated", W2, "select public.friend_respond($1, true)", [W1]);
const seenB = (await as("authenticated", W1, "select * from public.friends_list()")).rows.find((f) => f.user_id === W2);
ok("a friend on the website shows as in monteworks", seenB?.online === true && seenB?.current_product === "monteworks");
ok("its name reads as monteworks.com", (await as("anon", null, "select name from public.products where id = 'monteworks'")).rows[0]?.name === "monteworks.com");

// --- websites give way to a game that's still reporting
const where = async (who) => (await db.query("select current_product p, last_seen_at s from public.profiles where id = $1", [who])).rows[0];
await as("authenticated", W2, "select public.heartbeat('my-game')");
ok("a game takes over from the website at once", (await where(W2)).p === "my-game");
const gameSeen = (await where(W2)).s;
await as("authenticated", W2, "select public.heartbeat('monteworks')");
ok("the website gives way while the game is reporting", (await where(W2)).p === "my-game"
  && (await where(W2)).s.getTime() === gameSeen.getTime());
const seenInGame = (await as("authenticated", W1, "select * from public.friends_list()")).rows.find((f) => f.user_id === W2);
ok("so friends see the game", seenInGame?.online === true && seenInGame?.current_product === "my-game");
await db.query("update public.profiles set last_seen_at = now() - interval '100 seconds' where id = $1", [W2]);
await as("authenticated", W2, "select public.heartbeat('monteworks')");
ok("once the game stops, the website takes over", (await where(W2)).p === "monteworks");
await db.query("insert into public.products (id, name, is_website) values ('other-site', 'other site', true)");
await as("authenticated", W2, "select public.heartbeat('other-site')");
ok("one website may take over from another", (await where(W2)).p === "other-site");
await as("authenticated", W2, "select public.heartbeat('my-game')");
await as("authenticated", W2, "select public.heartbeat()");
ok("a report with no product still counts (games that don't say which)", (await where(W2)).p === null);
ok("only monteworks and its arcade are websites so far", (await db.query("select string_agg(id, ',' order by id) w from public.products where is_website")).rows[0].w === "monteworks,monteworks-arcade,other-site");
const marked = await as("authenticated", W2, "update public.products set is_website = true where id = 'my-game'").catch(() => ({ affectedRows: 0 }));
ok("players can't mark a product as a website", marked.affectedRows === 0
  && (await db.query("select is_website w from public.products where id = 'my-game'")).rows[0].w === false);

// --- friends see when a friend was last around
const L1 = (await db.query("insert into auth.users (email) values ('l1@x.test') returning id")).rows[0].id;
const L2 = (await db.query("insert into auth.users (email) values ('l2@x.test') returning id")).rows[0].id;
const friendOf = async (me, other) => (await as("authenticated", me, "select * from public.friends_list()")).rows.find((f) => f.user_id === other);
await as("authenticated", L2, "select public.heartbeat('my-game')");
await as("authenticated", L1, "select public.friend_request($1)", [L2]);
ok("a pending request shows no last seen time, either way", (await friendOf(L1, L2)).last_seen_at === null
  && (await friendOf(L2, L1)).last_seen_at === null);
await as("authenticated", L2, "select public.friend_respond($1, true)", [L1]);
ok("a friend who never reported has no last seen time", (await friendOf(L2, L1)).last_seen_at === null);
await db.query("update public.profiles set last_seen_at = now() - interval '3 hours' where id = $1", [L2]);
const longGone = await friendOf(L1, L2);
ok("an offline friend shows when they were last seen", longGone.online === false && longGone.current_product === null
  && Math.abs(Date.now() - longGone.last_seen_at.getTime() - 3 * 3600e3) < 60e3);
await fails("signed-out visitors still can't list friends", "permission denied", () =>
  as("anon", null, "select * from public.friends_list()"));

// --- friends see which server a friend is on (20261214000400)
const S1 = (await db.query("insert into auth.users (email) values ('s1@x.test') returning id")).rows[0].id;
const S2 = (await db.query("insert into auth.users (email) values ('s2@x.test') returning id")).rows[0].id;
const serverOf = async (who) => (await db.query("select current_server s from public.profiles where id = $1", [who])).rows[0].s;
await as("authenticated", S2, "select public.heartbeat('my-game', '1000')");
ok("a game's heartbeat can name the server", (await serverOf(S2)) === "1000");
await as("authenticated", S1, "select public.friend_request($1)", [S2]);
ok("a pending request shows no server, either way", (await friendOf(S1, S2)).current_server === null
  && (await friendOf(S2, S1)).current_server === null);
await as("authenticated", S2, "select public.friend_respond($1, true)", [S1]);
const onServer = await friendOf(S1, S2);
ok("an accepted friend sees the server", onServer.online === true && onServer.current_product === "my-game" && onServer.current_server === "1000");
ok("a friend who names no server has none", (await friendOf(S2, S1)).current_server === null);
await as("authenticated", S2, "select public.heartbeat('monteworks', 'sneaky')");
ok("a website's heartbeat changes nothing while the game reports", (await serverOf(S2)) === "1000");
await as("authenticated", S2, "select public.heartbeat('my-game')");
ok("a heartbeat with no server clears it (back at the menu)", (await serverOf(S2)) === null);
await as("authenticated", S2, "select public.heartbeat('my-game', $1)", ["  " + "x".repeat(200) + "  "]);
ok("a long name is cut to 64", (await serverOf(S2)).length === 64);
await as("authenticated", S2, "select public.heartbeat('my-game', '   ')");
ok("a blank name is no server", (await serverOf(S2)) === null);
await as("authenticated", S2, "select public.heartbeat('my-game', '1000')");
await db.query("update public.profiles set last_seen_at = now() - interval '100 seconds' where id = $1", [S2]);
await as("authenticated", S2, "select public.heartbeat('monteworks', 'sneaky')");
ok("a website that takes over names no server", (await serverOf(S2)) === null && (await where(S2)).p === "monteworks");
await as("authenticated", S2, "select public.heartbeat('my-game', '1000')");
await db.query("update public.profiles set last_seen_at = now() - interval '3 hours' where id = $1", [S2]);
ok("an offline friend's server isn't told", (await friendOf(S1, S2)).current_server === null);
await as("authenticated", S2, "select public.heartbeat('no-such-game', '1000')");
ok("an unknown product has no server", (await serverOf(S2)) === null);
ok("the server isn't a column players can read", (await as("authenticated", S1,
  "select current_server from public.profiles where id = $1", [S2]).then(() => false, (e) => /permission denied/.test(e.message))));
await fails("signed-out visitors can't report a server", "permission denied", () =>
  as("anon", null, "select public.heartbeat('my-game', '1000')"));

// --- inviting a friend to your server (20261214000500)
const invitesFor = async (who, product = "my-game") =>
  (await as("authenticated", who, "select * from public.friend_invites_take($1)", [product])).rows;
const invite = (from, to) => as("authenticated", from, "select public.friend_invite($1) r", [to]);
const inviteRows = async () => Number((await db.query("select count(*) n from public.game_invites")).rows[0].n);
await fails("you can't invite from a menu", "not_on_a_server", () => invite(S2, S1));
await as("authenticated", S2, "select public.heartbeat('my-game', '1000')");
ok("an invite goes to an accepted friend", (await invite(S2, S1)).rows[0].r === "sent");
await fails("asking the same friend again at once is refused", "too_many_requests", () => invite(S2, S1));
await fails("a stranger can't be invited", "bad_target", () => invite(S2, A));
await fails("nor yourself", "bad_target", () => invite(S2, S2));
ok("nobody else gets it", (await invitesFor(S2)).length === 0 && (await invitesFor(A)).length === 0);
ok("another game doesn't get it", (await invitesFor(S1, "monteworks")).length === 0);
const gotInvite = await invitesFor(S1);
ok("the friend gets it, with the server and who asked", gotInvite.length === 1 && gotInvite[0].from_user === S2 && gotInvite[0].server === "1000");
ok("an invite is handed over once", (await invitesFor(S1)).length === 0);
await db.query("update public.game_invites set created_at = now() - interval '30 seconds'");
await as("authenticated", S2, "select public.heartbeat('my-game', '1001')");
await invite(S2, S1);
const newer = await invitesFor(S1);
ok("a newer invite replaces the older one", newer.length === 1 && newer[0].server === "1001" && (await inviteRows()) === 1);
await db.query("update public.game_invites set created_at = now() - interval '3 minutes', taken_at = null");
ok("an invite lasts two minutes, and old ones are cleared", (await invitesFor(S1)).length === 0 && (await inviteRows()) === 0);
await db.query("update public.profiles set last_seen_at = now() - interval '3 hours' where id = $1", [S2]);
await fails("an offline player can't invite", "not_on_a_server", () => invite(S2, S1));
await as("authenticated", S2, "select public.heartbeat('my-game', '1000')");
await invite(S2, S1);
await as("authenticated", S1, "select public.block_user($1)", [S2]);
ok("a blocked player's invite never arrives", (await invitesFor(S1)).length === 0);
await fails("and they can't send another", "bad_target", () => invite(S2, S1));
ok("the invites aren't a table players can read", (await as("authenticated", S1,
  "select * from public.game_invites").then(() => false, (e) => /permission denied/.test(e.message))));
await fails("signed-out visitors can't invite", "permission denied", () => as("anon", null, "select public.friend_invite($1)", [S1]));

// --- public profile pages are opt-in
const page = async (name, role = "anon", who = null) =>
  (await as(role, who, "select public.public_profile($1) p", [name])).rows[0].p;
ok("a profile is private until its owner says otherwise", (await page("Alice")) === null);
ok("another player can't make it public", (await as("authenticated", B,
  "update public.profiles set is_public = true where id = $1", [A])).affectedRows === 0 && (await page("Alice")) === null);
await as("authenticated", A, "update public.profiles set is_public = true where id = $1", [A]);
const alicePage = await page("alice");
ok("a public profile opens for signed-out visitors, whatever the capitals", alicePage?.id === A && alicePage.username === "Alice"
  && alicePage.display_name === "Alice Tosser" && typeof alicePage.member_since === "string");
ok("and for signed-in ones", (await page("Alice", "authenticated", S1))?.id === A);
ok("but not for a player either side of a block", (await page("Alice", "authenticated", B)) === null);
ok("it lists the games played", alicePage.games.length === 1 && alicePage.games[0].id === "my-game" && alicePage.games[0].name === "My Game");
const aliceRank = alicePage.ranks.find((r) => r.leaderboard === "my-game:high-score");
ok("and the place on each leaderboard", alicePage.ranks.length === 1 && aliceRank.score === 100 && aliceRank.rank === 2
  && aliceRank.product === "My Game");
await db.query("update public.profiles set last_seen_at = now() - interval '1 hour' where id = $1", [A]);
const away = await page("Alice");
ok("offline shows no game", away.online === false && away.current_product === null);
await as("authenticated", A, "select public.heartbeat('my-game')");
const here = await page("Alice");
ok("online shows the game", here.online === true && here.current_product.id === "my-game" && here.current_product.name === "My Game");
ok("nothing private is on the page", Object.keys(here).sort().join() ===
  "auto_spotlight,avatar_url,badges,bio,current_product,design,display_name,games,id,member_since,online,pinned,ranks,spotlight,username,viewer,visibility"
  && here.viewer === null);
ok("a username nobody has gives nothing", (await page("nobody_here")) === null && (await page(null)) === null);
await as("authenticated", G, "update public.profiles set username = 'Guesty', is_public = true where id = $1", [G], true);
ok("a guest never gets a page", (await page("Guesty")) === null);
ok("signed-in players can read the switch", (await as("authenticated", B,
  "select is_public from public.profiles where id = $1", [A])).rows[0].is_public === true);
await fails("signed-out visitors still can't read the profiles table", "permission denied", () =>
  as("anon", null, "select username from public.profiles"));
await as("authenticated", A, "update public.profiles set is_public = false where id = $1", [A]);
ok("switching it off takes the page down", (await page("Alice")) === null);

// --- the daily login reward
const before = await bal(L1, "diamonds");
const paid = (await as("authenticated", L1, "select public.claim_reward('monteworks:daily-login', 'daily-key-0001') b")).rows[0].b;
ok("the daily reward pays 10 diamonds", Number(paid) === before + 10 && (await bal(L1, "diamonds")) === before + 10);
await fails("only once a day", "reward_limit_reached", () =>
  as("authenticated", L1, "select public.claim_reward('monteworks:daily-login', 'daily-key-0002')"));
ok("the player can see today's claim", (await as("authenticated", L1,
  "select claimed_at from public.reward_claims where reward_id = 'monteworks:daily-login' and claimed_at >= date_trunc('day', now())")).rows.length === 1);
await db.query("update public.reward_claims set claimed_at = claimed_at - interval '1 day' where user_id = $1 and reward_id = 'monteworks:daily-login'", [L1]);
await as("authenticated", L1, "select public.claim_reward('monteworks:daily-login', 'daily-key-0003')");
ok("and again the next day", (await bal(L1, "diamonds")) === before + 20);
await fails("signed-out visitors can't claim it", "permission denied", () =>
  as("anon", null, "select public.claim_reward('monteworks:daily-login', 'daily-key-0004')"));

// --- signed-in deviceRows
const DV = (await db.query("insert into auth.users (email) values ('d@x.test') returning id")).rows[0].id;
const device = async (agent, ip, age = "0 minutes") => (await db.query(
  "insert into auth.sessions (user_id, created_at, user_agent, ip) values ($1, now() - $2::interval, $3, $4) returning id",
  [DV, age, agent, ip])).rows[0].id;
const thisOne = await device("Mozilla/5.0 (Windows NT 10.0) Firefox/162.0", "203.0.113.7", "3 hours");
const gamePc = await device("UnityPlayer/7000.0.0a23 (UnityWebRequest/1.0)", "203.0.113.8", "2 days");
const viaSteam = await device("Deno/2.1.4 (variant; SupabaseEdgeRuntime/1.79.1)", "198.51.100.1", "5 days");
const viaSite = await device(null, "198.51.100.2", "6 days");
const handedD = await device("Deno/2.1.4 (variant; SupabaseEdgeRuntime/1.79.1)", "198.51.100.1");
await as("service_role", null, "select public.handoff_session_mark($1, $2, 'tomato-toss')", [handedD, DV]);
await db.query("update auth.sessions set refreshed_at = (now() - interval '10 minutes') at time zone 'utc' where id = $1", [gamePc]);
await db.query("insert into auth.sessions (user_id, not_after) values ($1, now() - interval '1 hour')", [DV]);
const otherUsers = await signIn(A, "0 minutes");
const deviceRows = (await asSession(DV, thisOne, "select * from public.sessions_list()")).rows;
const deviceRow = (id) => deviceRows.find((d) => d.id === id);
ok("a player sees their own live sessions and no one else's", deviceRows.length === 5 && !deviceRow(otherUsers));
ok("the one in use is marked", deviceRows.filter((d) => d.is_current).length === 1 && deviceRow(thisOne).is_current === true);
ok("a device that talks to Auth itself shows its address", deviceRow(thisOne).ip === "203.0.113.7" && deviceRow(gamePc).ip === "203.0.113.8"
  && deviceRow(gamePc).user_agent.startsWith("UnityPlayer/"));
ok("a session made by our servers shows no address", deviceRow(viaSteam).ip === null && deviceRow(viaSite).ip === null && deviceRow(handedD).ip === null);
ok("a hand-off session names its product and its real start", deviceRow(handedD).product_id === "tomato-toss"
  && Date.now() - deviceRow(handedD).signed_in_at.getTime() < 60e3 && deviceRow(thisOne).product_id === null);
ok("last active is the latest renewal", Math.abs(Date.now() - deviceRow(gamePc).last_active_at.getTime() - 600e3) < 60e3
  && Math.abs(Date.now() - deviceRow(thisOne).last_active_at.getTime() - 3 * 3600e3) < 60e3);
ok("most recently active first", deviceRows[0].id === handedD && deviceRows[1].id === gamePc);
await fails("a hand-off session can't list the others", "sign_in_again", () => asSession(DV, handedD, "select * from public.sessions_list()"));
await fails("or end one", "sign_in_again", () => asSession(DV, handedD, "select public.session_end($1)", [gamePc]));
await fails("or end them all", "sign_in_again", () => asSession(DV, handedD, "select public.sessions_end_others()"));
await fails("signed-out visitors can't list sessions", "permission denied", () => as("anon", null, "select * from public.sessions_list()"));
ok("someone else's session can't be endedCount", (await asSession(DV, thisOne, "select public.session_end($1) e", [otherUsers])).rows[0].e === false
  && (await db.query("select count(*)::int n from auth.sessions where id = $1", [otherUsers])).rows[0].n === 1);
await fails("the session in use isn't endedCount this way", "current_session", () => asSession(DV, thisOne, "select public.session_end($1)", [thisOne]));
ok("one device can be signed out", (await asSession(DV, thisOne, "select public.session_end($1) e", [gamePc])).rows[0].e === true
  && (await db.query("select count(*)::int n from auth.sessions where id = $1", [gamePc])).rows[0].n === 0);
await fails("ending the rest needs a session to keep", "sign_in_again", () => as("authenticated", DV, "select public.sessions_end_others()"));
const endedCount = (await asSession(DV, thisOne, "select public.sessions_end_others() n")).rows[0].n;
const leftOver = (await db.query("select id from auth.sessions where user_id = $1", [DV])).rows;
ok("sign out everywhere else keeps only this one", endedCount === 4 && leftOver.length === 1 && leftOver[0].id === thisOne
  && (await db.query("select count(*)::int n from public.handoff_sessions where user_id = $1", [DV])).rows[0].n === 0);
ok("and leaves other players alone", (await db.query("select count(*)::int n from auth.sessions where id = $1", [otherUsers])).rows[0].n === 1);

// --- cross-game unlocks
ok("what was already played is written down", (await db.query(
  "select count(*)::int n from public.product_plays where user_id = $1 and product_id = 'my-game'", [A])).rows[0].n === 1);
const U = (await db.query("insert into auth.users (email) values ('u@x.test') returning id")).rows[0].id;
const U2 = (await db.query("insert into auth.users (email) values ('u2@x.test') returning id")).rows[0].id;
await db.exec(`
  insert into public.products (id, name) values ('game-two', 'Game Two');
  insert into public.skus (id, product_id, kind, name) values
    ('game-two:hat', 'game-two', 'item', 'Hat'), ('game-two:cape', 'game-two', 'item', 'Cape'),
    ('game-two:crown', 'game-two', 'item', 'Crown'), ('game-two:old', 'game-two', 'item', 'Old'),
    ('game-two:pack', 'game-two', 'currency_pack', 'Pack');
  update public.skus set grants_currency = 'diamonds', grants_amount = 999, repeatable = true where id = 'game-two:pack';
  update public.skus set active = false where id = 'game-two:old';
  insert into public.unlock_rules (sku_id, requires_product) values ('game-two:hat', 'my-game'), ('game-two:old', 'my-game'), ('game-two:pack', 'my-game');
  insert into public.unlock_rules (sku_id, requires_sku) values ('game-two:cape', 'game-two:hat');
  insert into public.unlock_rules (sku_id, requires_product, requires_sku) values ('game-two:crown', 'game-two', 'game-two:cape');
`);
const owned = async (who) => (await as("authenticated", who,
  "select sku_id, source from public.entitlements where sku_id like 'game-two:%' order by sku_id")).rows.map((e) => e.sku_id).join();
const plays = async (who) => (await as("authenticated", who, "select product_id from public.product_plays order by 1")).rows.map((r) => r.product_id).join();
ok("nothing is unlocked before playing", (await as("authenticated", U, "select public.claim_unlocks() u")).rows[0].u.length === 0 && (await owned(U)) === "");
await as("authenticated", U, "select public.heartbeat('monteworks')");
ok("a website isn't a game played", (await plays(U)) === "");
await as("authenticated", U, "select public.heartbeat('my-game')");
ok("the first report from a game writes the play down", (await plays(U)) === "my-game");
ok("and unlocks what it earns, and what that earns in turn", (await owned(U)) === "game-two:cape,game-two:hat");
ok("an unlock says it was one", (await as("authenticated", U,
  "select source from public.entitlements where sku_id = 'game-two:hat'")).rows[0].source === "unlock");
ok("no currency and nothing switched off is handed out", (await bal(U, "diamonds")) === 0);
const firstPlay = (await db.query("select first_played_at t from public.product_plays where user_id = $1", [U])).rows[0].t;
await as("authenticated", U, "select public.heartbeat('my-game')");
ok("later reports change nothing", (await db.query("select first_played_at t from public.product_plays where user_id = $1", [U])).rows[0].t.getTime() === firstPlay.getTime());
await as("authenticated", U, "select public.heartbeat('game-two')");
ok("a rule with two needs waits for both", (await owned(U)) === "game-two:cape,game-two:crown,game-two:hat");
await as("authenticated", U2, "select public.heartbeat('game-two')");
ok("playing only the second game unlocks none of it", (await owned(U2)) === "");
await as("service_role", null, "select public.grant_sku($1, 'game-two:cape', 'grant-cape-0001')", [U2]);
const claimed = (await as("authenticated", U2, "select public.claim_unlocks() u")).rows[0].u;
ok("owning an item unlocks the next when claimed", claimed.join() === "game-two:crown" && (await owned(U2)) === "game-two:cape,game-two:crown");
ok("claiming again gives nothing new", (await as("authenticated", U2, "select public.claim_unlocks() u")).rows[0].u.length === 0);
await fails("players can't write plays", "permission denied", () =>
  as("authenticated", U2, "insert into public.product_plays (user_id, product_id) values ($1, 'my-game')", [U2]));
await fails("or rules", "permission denied", () =>
  as("authenticated", U2, "insert into public.unlock_rules (sku_id, requires_product) values ('game-two:hat', 'game-two')"));
await fails("or hand themselves unlocks as someone else", "permission denied", () =>
  as("authenticated", U2, "select public.unlocks_grant($1)", [U]));
ok("players see only their own plays", (await as("authenticated", U2, "select * from public.product_plays")).rows.every((r) => r.user_id === U2));
ok("anyone can read the rules", (await as("anon", null, "select count(*)::int n from public.unlock_rules")).rows[0].n === 5);
await fails("signed-out visitors can't claim", "permission denied", () => as("anon", null, "select public.claim_unlocks()"));
await as("authenticated", U, "update public.profiles set username = 'Unlocker', is_public = true where id = $1", [U]);
ok("a public profile lists every game seen in", (await page("Unlocker")).games.map((g) => g.id).join() === "game-two,my-game");
await db.exec("delete from public.unlock_rules");

// --- the first real rules (20261214000200): they wait for their games, then hand out by play
{
  const first = readFileSync(join(dir, "20261214000200_first_unlock_rules.sql"), "utf8");
  const firstItems = "('kill-comedy:tomato-tosser', 'scary-night:comedy-club-regular')";
  ok("the first rules wait for games that aren't there", (await db.query(
    `select count(*)::int n from public.skus where id in ${firstItems}`)).rows[0].n === 0);
  await db.exec("insert into public.products (id, name) values ('kill-comedy', 'Kill Comedy'), ('scary-night', 'Scary Night')");
  await db.exec(first);
  await db.exec(first);
  ok("run twice, they make two items and two rules", (await db.query(
    `select (select count(*) from public.skus where id in ${firstItems})::int s, (select count(*) from public.unlock_rules)::int r`)).rows[0].s === 2
    && (await db.query("select count(*)::int n from public.unlock_rules")).rows[0].n === 2);
  const T = (await db.query("insert into auth.users (email) values ('toss@x.test') returning id")).rows[0].id;
  const has = async () => (await as("authenticated", T, "select sku_id from public.entitlements order by sku_id")).rows.map((e) => e.sku_id).join();
  ok("nothing before playing", (await as("authenticated", T, "select public.claim_unlocks() u")).rows[0].u.length === 0);
  await as("authenticated", T, "select public.heartbeat('tomato-toss')");
  ok("playing Tomato Toss gives the Kill Comedy item", (await has()) === "kill-comedy:tomato-tosser");
  await as("authenticated", T, "select public.heartbeat('kill-comedy')");
  ok("playing Kill Comedy gives the Scary Night item", (await has()) === "kill-comedy:tomato-tosser,scary-night:comedy-club-regular");
  await db.query("delete from auth.users where id = $1", [T]);
  await db.exec(`delete from public.unlock_rules; delete from public.skus where id in ${firstItems}; delete from public.products where id in ('kill-comedy', 'scary-night')`);
}

// --- bans end, say why, and can be appealed
{
const banKey = (await as("service_role", null, "select public.game_server_register('my-game', 'Bans') k")).rows[0].k;
const P = (await db.query("insert into auth.users (email) values ('p@x.test') returning id")).rows[0].id;
const banFor = async (user, banned, hours = null, reason = null, note = null) => (await as("anon", null,
  "select public.game_character_set_ban($1, 'my-game', $2, $3, $4, $5, $6) r", [banKey, user, banned, hours, reason, note])).rows[0].r;
const banRow = async (user) => (await db.query(
  "select c.banned, c.banned_at, c.banned_until, c.ban_reason, n.note ban_note from public.game_characters c left join public.game_ban_notes n using (product_id, user_id) where c.product_id = 'my-game' and c.user_id = $1", [user])).rows[0];
const hoursLeft = (r) => (r.banned_until.getTime() - Date.now()) / 3600e3;
await as("anon", null, "select public.game_character_set_ban($1, 'my-game', $2, true)", [banKey, P]);
ok("a ban with no length lasts 3 days", Math.abs(hoursLeft(await banRow(P)) - 72) < 0.1);
await banFor(P, false);
const cleared = await banRow(P);
ok("lifting a ban clears what it carried", cleared.banned === false && cleared.banned_until === null && cleared.banned_at === null);
await banFor(P, true, 12, "  Cheating  ", "seen by two mods");
const twelve = await banRow(P);
ok("a ban carries its length, reason and note", Math.abs(hoursLeft(twelve) - 12) < 0.1 && twelve.ban_reason === "Cheating" && twelve.ban_note === "seen by two mods");
await fails("no ban is longer than 45 days", "ban_too_long", () => banFor(P, true, 1081));
await fails("or shorter than an hour", "bad_ban", () => banFor(P, true, 0));
await fails("a reason has a length limit", "bad_ban", () => banFor(P, true, 12, "x".repeat(201)));
await banFor(P, true, 1080);
const longest = await banRow(P);
ok("banning again moves the end and keeps the start and reason", Math.abs(hoursLeft(longest) - 1080) < 0.1
  && longest.banned_at.getTime() === twelve.banned_at.getTime() && longest.ban_reason === "Cheating" && longest.ban_note === "seen by two mods");
await db.query("update public.game_characters set banned_at = banned_at - interval '10 days', banned_until = now() + interval '1 day' where user_id = $1 and product_id = 'my-game'", [P]);
await banFor(P, true, 1080);
ok("the end is never more than 45 days after the start", Math.abs(hoursLeft(await banRow(P)) - 35 * 24) < 0.1);
await fails("the table itself refuses a ban with no end", "game_characters_ban_ends", () =>
  db.query("update public.game_characters set banned_until = null where user_id = $1 and product_id = 'my-game'", [P]));
const enterBans = async (user) => (await as("anon", null, "select public.game_character_enter($1, $2, 'my-game') e",
  [banKey, (await as("authenticated", user, "select public.game_ticket_create('my-game') t")).rows[0].t])).rows[0].e;
const refusedP = await enterBans(P);
ok("entering says until when and why", refusedP.banned === true && refusedP.ban_reason === "Cheating" && typeof refusedP.banned_until === "string");
const savedP = (await as("anon", null, "select public.game_characters_save($1, 'my-game', $2::jsonb) s",
  [banKey, JSON.stringify([{ user_id: P, data: null }])])).rows[0].s;
ok("so does saving", savedP.banned.length === 1 && savedP.bans[P].reason === "Cheating" && typeof savedP.bans[P].until === "string");

const mine = (await as("authenticated", P, "select * from public.my_bans()")).rows;
ok("a player sees their ban and its reason", mine.length === 1 && mine[0].product_id === "my-game" && mine[0].reason === "Cheating" && mine[0].appeal_status === null);
await fails("but not the owner's note", "permission denied", () =>
  as("authenticated", P, "select note from public.game_ban_notes"));
ok("their character is still theirs to read", (await as("authenticated", P,
  "select * from public.game_characters")).rows[0].ban_reason === "Cheating");
ok("nobody else sees it", (await as("authenticated", B, "select * from public.my_bans()")).rows.length === 0);
await fails("only a banned player can appeal", "not_banned", () => as("authenticated", B, "select public.ban_appeal('my-game', 'please')"));
await fails("an appeal needs words", "bad_appeal", () => as("authenticated", P, "select public.ban_appeal('my-game', '   ')"));
await fails("and not too many", "bad_appeal", () => as("authenticated", P, "select public.ban_appeal('my-game', $1)", ["x".repeat(1001)]));
const appealId = (await as("authenticated", P, "select public.ban_appeal('my-game', 'It was my brother.') a")).rows[0].a;
await fails("one appeal per ban", "already_appealed", () => as("authenticated", P, "select public.ban_appeal('my-game', 'Again.')"));
ok("the appeal shows beside the ban", (await as("authenticated", P, "select * from public.my_bans()")).rows[0].appeal_status === "open");
await fails("players can't answer appeals", "permission denied", () =>
  as("authenticated", P, "select public.ban_appeal_answer($1, true)", [appealId]));
await fails("or write them directly", "permission denied", () =>
  as("authenticated", P, "update public.ban_appeals set status = 'accepted'"));
ok("players read only their own appeals", (await as("authenticated", B, "select * from public.ban_appeals")).rows.length === 0);
await as("service_role", null, "select public.ban_appeal_answer($1, false, 'The logs say otherwise.')", [appealId]);
const refusedAppeal = (await as("authenticated", P, "select * from public.my_bans()")).rows[0];
ok("a refused appeal leaves the ban and shows the answer", refusedAppeal.appeal_status === "refused" && refusedAppeal.appeal_answer === "The logs say otherwise.");
await fails("an answered appeal can't be answered again", "no_open_appeal", () =>
  as("service_role", null, "select public.ban_appeal_answer($1, true)", [appealId]));

await banFor(P, false);
await banFor(P, true, 24, "Spam");
const appeal2 = (await as("authenticated", P, "select public.ban_appeal('my-game', 'Sorry.') a")).rows[0].a;
ok("a new ban can be appealed afresh", appeal2 !== appealId);
await as("service_role", null, "select public.ban_appeal_answer($1, true, 'OK, lifted.')", [appeal2]);
ok("accepting an appeal lifts the ban", (await banRow(P)).banned === false && (await enterBans(P)).banned === false
  && (await as("authenticated", P, "select status, answer from public.ban_appeals where id = $1", [appeal2])).rows[0].status === "accepted");
await as("anon", null, "select public.game_characters_save($1, 'my-game', $2::jsonb)", [banKey, JSON.stringify([{ user_id: P, data: null, release: true }])]);

await banFor(P, true, 24);
const appeal3 = (await as("authenticated", P, "select public.ban_appeal('my-game', 'Hello?') a")).rows[0].a;
await banFor(P, false);
ok("a server lifting the ban closes its open appeal", (await db.query("select status from public.ban_appeals where id = $1", [appeal3])).rows[0].status === "accepted");

await banFor(P, true, 2);
await db.query("update public.game_characters set banned_at = now() - interval '3 hours', banned_until = now() - interval '1 hour' where user_id = $1 and product_id = 'my-game'", [P]);
const after = await enterBans(P);
ok("a ban that has ended is no ban", after.banned === false && after.banned_until === null
  && (await as("authenticated", P, "select * from public.my_bans()")).rows.length === 0);
await fails("and can't be appealed", "not_banned", () => as("authenticated", P, "select public.ban_appeal('my-game', 'Late.')"));
await as("anon", null, "select public.game_characters_save($1, 'my-game', $2::jsonb)", [banKey, JSON.stringify([{ user_id: P, data: null, release: true }])]);
await banFor(P, true, 6, "Again");
const fresh = await banRow(P);
ok("banning after an ended ban starts a new one", Date.now() - fresh.banned_at.getTime() < 60e3 && Math.abs(hoursLeft(fresh) - 6) < 0.1 && fresh.ban_note === null);
}

// --- download my data
{
  const X = (await db.query("insert into auth.users (email) values ('x@x.test') returning id")).rows[0].id;
  const Y = (await db.query("insert into auth.users (email) values ('y@x.test') returning id")).rows[0].id;
  const xSession = (await db.query("insert into auth.sessions (user_id, user_agent, ip) values ($1, 'Mozilla/5.0 Firefox', '203.0.113.9') returning id", [X])).rows[0].id;
  await db.query("insert into auth.identities (user_id, provider, identity_data) values ($1, 'email', '{\"email\":\"x@x.test\"}')", [X]);
  await as("authenticated", X, "update public.profiles set username = 'Exporter' where id = $1", [X]);
  await as("authenticated", Y, "update public.profiles set username = 'Other' where id = $1", [Y]);
  await as("authenticated", X, "select public.heartbeat('my-game')");
  await as("authenticated", X, "select public.claim_reward('monteworks:daily-login', 'export-key-0001')");
  await as("authenticated", X, "select public.save_put('my-game', 'default', '{\"level\":4}'::jsonb)");
  await as("authenticated", X, "select public.submit_score('my-game:high-score', 42)");
  await as("authenticated", X, "select public.friend_request($1)", [Y]);
  await as("authenticated", Y, "select public.wallet_apply($1, 'diamonds', 1, 'x', 'never-0000001')", [Y]).catch(() => {});
  await as("service_role", null, "select public.wallet_apply($1, 'diamonds', 77, 'test', 'export-other-01')", [Y]);
  const key = (await as("service_role", null, "select public.game_server_register('my-game', 'Export') k")).rows[0].k;
  await as("anon", null, "select public.game_character_set_ban($1, 'my-game', $2, true, 5, 'Rude', 'private words')", [key, X]);
  await as("authenticated", X, "select public.ban_appeal('my-game', 'Sorry')");
  const mineOut = (await asSession(X, xSession, "select public.account_export() e")).rows[0].e;
  ok("the export has the account and how it signs in", mineOut.account.id === X && mineOut.account.email === "x@x.test"
    && mineOut.sign_in_methods.length === 1 && mineOut.sign_in_methods[0].provider === "email" && mineOut.profile.username === "Exporter");
  ok("its money and rewards", mineOut.wallets.length === 1 && mineOut.wallets[0].balance === 10 && mineOut.ledger.length === 1
    && mineOut.reward_claims.length === 1);
  ok("its saves, scores and games played", mineOut.saves[0].data.level === 4 && mineOut.scores[0].score === 42
    && mineOut.games_played[0].product_id === "my-game");
  ok("its character, ban and appeal", mineOut.characters[0].banned === true && mineOut.characters[0].ban_reason === "Rude"
    && mineOut.ban_appeals[0].message === "Sorry");
  ok("its sessions and friends", mineOut.sessions.length === 1 && mineOut.sessions[0].ip === "203.0.113.9"
    && mineOut.friends.length === 1 && mineOut.friends[0].username === "Other" && mineOut.friends[0].status === "outgoing");
  const text = JSON.stringify(mineOut);
  ok("nothing of anyone else's money, and no private note or keys", !text.includes("private words") && !text.includes("export-key-0001")
    && !text.includes("export-other-01") && !text.includes('"balance":77'));
  const handedX = (await db.query("insert into auth.sessions (user_id) values ($1) returning id", [X])).rows[0].id;
  await as("service_role", null, "select public.handoff_session_mark($1, $2, 'my-game')", [handedX, X]);
  await fails("a hand-off session can't take a copy", "sign_in_again", () => asSession(X, handedX, "select public.account_export()"));
  await fails("signed-out visitors can't export", "permission denied", () => as("anon", null, "select public.account_export()"));
}

// --- backup health
{
  const status = async () => (await as("service_role", null, "select public.backup_status() s")).rows[0].s;
  ok("with no backup recorded, it is overdue", (await status()).stale === true && (await status()).finished_at === null);
  await fails("players can't record a backup", "permission denied", () =>
    as("authenticated", A, "select public.backup_record(36, 252, 17)"));
  await fails("or read the history", "permission denied", () => as("authenticated", A, "select * from public.backup_runs"));
  await as("service_role", null, "select public.backup_record(36, 252, 17)");
  const fresh = await status();
  ok("a recorded backup is fresh", fresh.stale === false && fresh.tables === 36 && fresh.rows === 252 && fresh.accounts === 17 && fresh.hours_ago === 0);
  ok("a fresh backup sends no alert", (await as("service_role", null, "select public.backup_alert() r")).rows[0].r === "fresh");
  await db.query("update public.backup_runs set finished_at = now() - interval '49 hours'");
  const old = await status();
  ok("after two days it is overdue", old.stale === true && old.hours_ago === 49);
  ok("the alert says why it can't send here (no vault in the test database)",
    (await as("service_role", null, "select public.backup_alert() r")).rows[0].r === "no_vault");
  await fails("players can't trigger the alert", "permission denied", () => as("authenticated", A, "select public.backup_alert()"));
  await as("service_role", null, "select public.backup_record(36, 260, 18)");
  ok("the newest backup is the one that counts", (await status()).stale === false && (await status()).rows === 260);
}

// --- the admin page
{
  const Boss = (await db.query("insert into auth.users (email) values ('boss@x.test') returning id")).rows[0].id;
  const Pl = (await db.query("insert into auth.users (email) values ('player.one@x.test') returning id")).rows[0].id;
  await as("authenticated", Pl, "update public.profiles set username = 'Player_One' where id = $1", [Pl]);
  await as("authenticated", Boss, "update public.profiles set username = 'Boss' where id = $1", [Boss]);
  ok("nobody is an admin unless listed", (await db.query("select count(*)::int n from public.admins")).rows[0].n === 0
    && (await as("authenticated", Boss, "select public.is_admin() a")).rows[0].a === false);
  await fails("players can't list themselves", "permission denied", () =>
    as("authenticated", Pl, "insert into public.admins (user_id) values ($1)", [Pl]));
  await db.query("insert into public.admins (user_id) values ($1)", [Boss]);
  const bossSession = await signIn(Boss, "0 minutes");
  const boss = (sql, params = []) => asSession(Boss, bossSession, sql, params);
  ok("a listed account is an admin", (await boss("select public.is_admin() a")).rows[0].a === true);
  ok("a player is not", (await as("authenticated", Pl, "select public.is_admin() a")).rows[0].a === false);
  const handedBoss = await signIn(Boss, "0 minutes");
  await as("service_role", null, "select public.handoff_session_mark($1, $2, 'my-game')", [handedBoss, Boss]);
  ok("an admin's hand-off session is not", (await asSession(Boss, handedBoss, "select public.is_admin() a")).rows[0].a === false);
  for (const call of ["admin_overview()", "admin_find('pl')", `admin_player('${Pl}')`, `admin_set_ban('${Pl}', 'my-game', true)`,
    "admin_answer_appeal(1, true)", `admin_grant_currency('${Pl}', 'diamonds', 5, 'x')`, `admin_grant_item('${Pl}', 'my-game:dlc-1')`]) {
    await fails(`a player can't call ${call.split("(")[0]}`, "not_admin", () => as("authenticated", Pl, `select public.${call}`));
    await fails(`nor a hand-off session ${call.split("(")[0]}`, "not_admin", () => asSession(Boss, handedBoss, `select public.${call}`));
  }
  await fails("signed-out visitors can't reach it", "permission denied", () => as("anon", null, "select public.admin_overview()"));
  await fails("the check itself isn't callable", "permission denied", () => boss("select public.admin_check()"));
  await fails("nor the log readable directly", "permission denied", () => boss("select * from public.admin_log"));

  const found = async (q) => (await boss("select * from public.admin_find($1)", [q])).rows.map((r) => r.id);
  ok("find by the start of a username", (await found("player_o")).join() === Pl);
  ok("find by the start of an email", (await found("PLAYER.ONE@")).join() === Pl);
  ok("find by account id", (await found(Pl)).join() === Pl);
  ok("wildcards are taken as written", (await found("%%")).length === 0 && (await found("p")).length === 0);

  await boss("select public.admin_set_ban($1, 'my-game', true, 24, 'Cheating', 'two reports')", [Pl]);
  const number = (await db.query("select player_number n from public.game_characters where user_id = $1 and product_id = 'my-game'", [Pl])).rows[0].n;
  ok("find by player number", (await found(String(number))).join() === Pl);
  const seen = (await boss("select public.admin_player($1) p", [Pl])).rows[0].p;
  const game = seen.games.find((g) => g.product_id === "my-game");
  ok("an admin ban holds, with its reason and note", game.banned === true && game.ban_reason === "Cheating" && game.ban_note === "two reports"
    && (await as("authenticated", Pl, "select * from public.my_bans()")).rows[0].reason === "Cheating");
  ok("the player's page shows the account", seen.account.email === "player.one@x.test" && seen.profile.username === "Player_One");
  await fails("no admin ban is longer than 45 days either", "ban_too_long", () => boss("select public.admin_set_ban($1, 'my-game', true, 2000)", [Pl]));
  await fails("a website can't be banned from", "bad_ban", () => boss("select public.admin_set_ban($1, 'monteworks-arcade', true)", [Pl]));

  const appeal = (await as("authenticated", Pl, "select public.ban_appeal('my-game', 'Not me') a")).rows[0].a;
  const front = (await boss("select public.admin_overview() o")).rows[0].o;
  const listed = front.appeals.find((x) => x.id === Number(appeal));
  ok("the front page lists the open appeal with the note", listed?.username === "Player_One" && listed.ban_note === "two reports"
    && listed.message === "Not me");
  ok("and the last backup and the counts", front.backup.stale === false && front.accounts > 0 && front.bans >= 1);
  await boss("select public.admin_answer_appeal($1, true, 'Lifted.')", [appeal]);
  ok("accepting the appeal lifts the ban", (await as("authenticated", Pl, "select * from public.my_bans()")).rows.length === 0);
  await fails("a missing appeal is refused", "no_open_appeal", () => boss("select public.admin_answer_appeal(999999, true)"));

  const after = (await boss("select public.admin_grant_currency($1, 'diamonds', 250, 'Lost purchase') b", [Pl])).rows[0].b;
  ok("an admin can add currency", Number(after) === 250 && (await bal(Pl, "diamonds")) === 250);
  ok("the player sees why", (await as("authenticated", Pl, "select reason from public.ledger")).rows[0].reason === "support: Lost purchase");
  await boss("select public.admin_grant_currency($1, 'diamonds', -50, 'Correction')", [Pl]);
  ok("and take some back", (await bal(Pl, "diamonds")) === 200);
  await fails("but not below zero", "insufficient_funds", () => boss("select public.admin_grant_currency($1, 'diamonds', -500, 'Oops')", [Pl]));
  await fails("a grant needs a reason", "bad_grant", () => boss("select public.admin_grant_currency($1, 'diamonds', 5, ' ')", [Pl]));
  await fails("and a sane amount", "bad_grant", () => boss("select public.admin_grant_currency($1, 'diamonds', 5000000, 'x')", [Pl]));
  await boss("select public.admin_grant_item($1, 'my-game:dlc-1')", [Pl]);
  ok("an admin can give an item", (await as("authenticated", Pl, "select sku_id from public.entitlements")).rows[0].sku_id === "my-game:dlc-1");
  await fails("an unknown item is refused", "unknown_sku", () => boss("select public.admin_grant_item($1, 'nope')", [Pl]));

  const log = (await boss("select public.admin_overview() o")).rows[0].o.log;
  ok("everything an admin changed is in the log, newest first", log.map((l) => l.action).join() ===
    "grant_item,grant_currency,grant_currency,appeal_accepted,ban" && log[0].admin_name === "Boss" && log[0].target_name === "Player_One"
    && log[4].detail.reason === "Cheating");
  await db.query("delete from auth.users where id = $1", [Boss]);
  ok("a deleted admin is off the list", (await db.query("select count(*)::int n from public.admins")).rows[0].n === 0);
}

// --- social profiles (20261215000200): who sees a page, picture, bio, badges, posts, reports, profile bans
{
  const make = async (email, username, guest = false) => {
    const id = (await db.query("insert into auth.users (email, is_anonymous) values ($1, $2) returning id", [email, guest])).rows[0].id;
    if (username) await as("authenticated", id, "update public.profiles set username = $2 where id = $1", [id, username], guest);
    return id;
  };
  const Ow = await make("owner@x.test", "Owner");
  const Fr = await make("frenn@x.test", "Frenn");
  const St = await make("stranger@x.test", "Stranger");
  const Nn = await make("noname@x.test", null);
  const Gu = await make(null, "Guest_Page", true);
  const Mod = await make("mod@x.test", "Moddy");
  await db.query("insert into public.admins (user_id) values ($1)", [Mod]);
  const mod = (sql, params = []) => as("authenticated", Mod, sql, params);
  const view = async (who, name = "Owner") =>
    (await as(who ? "authenticated" : "anon", who, "select public.public_profile($1) p", [name])).rows[0].p;
  const postsOf = async (who, name = "Owner", before = null) =>
    (await as(who ? "authenticated" : "anon", who, "select public.profile_posts($1, $2) p", [name, before])).rows[0].p;
  const setVis = (who, v) => as("authenticated", who, "update public.profiles set visibility = $2 where id = $1", [who, v]);
  const row = async (who) => (await db.query("select visibility, is_public, bio, avatar_url from public.profiles where id = $1", [who])).rows[0];

  // who can see a page
  ok("a new page is private", (await row(Ow)).visibility === "private" && (await view(null)) === null && (await view(St)) === null);
  const self = await view(Ow);
  ok("but its owner can always see it", self?.id === Ow && self.viewer.relation === "self" && self.viewer.can_post === true
    && self.viewer.can_report === false);
  await setVis(Ow, "link");
  ok("anyone with the link, signed out too", (await view(null))?.id === Ow && (await row(Ow)).is_public === true);
  const asStranger = await view(St);
  ok("a stranger sees no relation and may report", asStranger.viewer.relation === "none"
    && asStranger.viewer.can_comment === false && asStranger.viewer.can_report === true);
  await as("authenticated", Ow, "update public.profiles set is_public = false where id = $1", [Ow]);
  ok("the old switch off means private", (await row(Ow)).visibility === "private");
  await as("authenticated", Ow, "update public.profiles set is_public = true where id = $1", [Ow]);
  ok("and on means anyone with the link", (await row(Ow)).visibility === "link");
  await setVis(Ow, "friends");
  ok("friends only counts as on for the old switch", (await row(Ow)).is_public === true);
  await as("authenticated", Ow, "update public.profiles set is_public = true where id = $1", [Ow]);
  ok("switching it on again leaves friends only alone", (await row(Ow)).visibility === "friends");
  ok("friends only: not for signed-out visitors or strangers", (await view(null)) === null && (await view(St)) === null);
  await as("authenticated", St, "select public.friend_request($1)", [Ow]);
  ok("nor for someone who has only asked", (await view(St)) === null);
  await as("authenticated", Ow, "select public.friend_request($1)", [Fr]);
  await as("authenticated", Fr, "select public.friend_request($1)", [Ow]);
  const asFriend = await view(Fr);
  ok("a friend sees it, and may comment", asFriend?.viewer.relation === "friends" && asFriend.viewer.can_comment === true
    && asFriend.viewer.can_post === false);
  await fails("the setting takes only the three values", "check constraint", () => setVis(Ow, "everyone"));
  ok("another player can't change it", (await as("authenticated", St,
    "update public.profiles set visibility = 'link' where id = $1", [Ow])).affectedRows === 0 && (await row(Ow)).visibility === "friends");
  await setVis(Ow, "link");
  ok("a stranger's request shows as incoming to the owner", (await as("authenticated", Ow,
    "select status from public.friends_list() where user_id = $1", [St])).rows[0].status === "incoming");
  ok("and as outgoing on the page for the stranger", (await view(St)).viewer.relation === "outgoing");
  await as("authenticated", Ow, "select public.block_user($1)", [St]);
  ok("a block hides the page from the blocked player", (await view(St)) === null && (await view(null))?.id === Ow);
  await as("authenticated", Ow, "select public.unblock_user($1)", [St]);
  await as("authenticated", St, "select public.block_user($1)", [Ow]);
  ok("and from the one who blocked", (await view(St)) === null);
  await as("authenticated", St, "select public.unblock_user($1)", [Ow]);
  await as("authenticated", Gu, "update public.profiles set visibility = 'link' where id = $1", [Gu], true);
  ok("a guest still never gets a page", (await view(null, "Guest_Page")) === null && (await view(Gu, "Guest_Page")) === null);

  // picture: one of the premade ones (20261216000100), never an upload
  await fails("players can't set a picture address themselves", "permission denied", () =>
    as("authenticated", Ow, "update public.profiles set avatar_url = 'https://evil.test/x.png' where id = $1", [Ow]));
  await fails("nor which picture it is", "permission denied", () =>
    as("authenticated", Ow, "update public.profiles set picture = 'Cat' where id = $1", [Ow]));
  const choices = (await as("anon", null, "select id from public.profile_pictures where active order by sort")).rows.map((r) => r.id);
  ok("anyone can read the 48 premade pictures, in order", choices.length === 48 && choices[0] === "EasySmile" && choices[47] === "RubberChicken");
  await fails("nobody can add one", "permission denied", () =>
    as("authenticated", Ow, "insert into public.profile_pictures (id, name, grp, sort) values ('Mine', 'Mine', 'People', 99)"));
  const url = (await as("authenticated", Ow, "select public.profile_set_picture('Cat') u")).rows[0].u;
  ok("a premade picture becomes the picture, by its address on the accounts website",
    url === "https://accounts.monteworks.com/avatars/Cat.png" && (await view(null)).avatar_url === url
    && (await db.query("select picture from public.profiles where id = $1", [Ow])).rows[0].picture === "Cat");
  for (const bad of ["cat", "Nope", "../Cat", "Cat.png", "", null]) {
    await fails(`not a picture nobody made: ${JSON.stringify(bad)}`, "bad_picture", () =>
      as("authenticated", Ow, "select public.profile_set_picture($1)", [bad]));
  }
  await db.query("update public.profile_pictures set active = false where id = 'Dog'");
  await fails("nor one taken out of the list", "bad_picture", () => as("authenticated", Ow, "select public.profile_set_picture('Dog')"));
  await db.query("update public.profile_pictures set active = true where id = 'Dog'");
  await fails("guests don't choose one", "sign_in_needed", () => as("authenticated", Gu, "select public.profile_set_picture('Cat')", [], true));
  ok("the upload rules are gone", (await db.query(
    "select count(*)::int n from pg_proc where proname in ('avatar_upload_room', 'avatar_name_ok', 'avatar_base')")).rows[0].n === 0);
  ok("the picture shows to friends in their list", (await as("authenticated", Fr,
    "select avatar_url from public.friends_list() where user_id = $1", [Ow])).rows[0].avatar_url === url);
  ok("and the owner sees which one it is", (await as("authenticated", Ow, "select public.my_profile() p")).rows[0].p.picture === "Cat");

  // bio
  const kept = (await as("authenticated", Ow, "select public.profile_set_bio($1) b",
    ["  Hello\r\n\r\n\r\n\n  \nworld‮  "])).rows[0].b;
  ok("a bio is tidied: line ends, empty lines, hidden characters", kept === "Hello\n\nworld" && (await view(null)).bio === kept,
    JSON.stringify(kept));
  await fails("a bio is 200 characters at most", "bad_bio", () =>
    as("authenticated", Ow, "select public.profile_set_bio($1)", ["x".repeat(201)]));
  await fails("and isn't readable from the profiles table", "permission denied", () =>
    as("authenticated", St, "select bio from public.profiles where id = $1", [Ow]));

  // badges
  await db.query(`insert into public.entitlements (user_id, sku_id, source)
    values ($1, 'my-game:dlc-1', 'unlock'), ($1, 'my-game:coins-1000', 'purchase')`, [Ow]);
  const shown = (await view(null)).badges;
  ok("unlocked items are badges, bought ones aren't", shown.length === 1 && shown[0].id === "my-game:dlc-1"
    && shown[0].name === "Expansion 1" && shown[0].game === "My Game");
  await as("authenticated", Ow, "select public.profile_hide_badge('my-game:dlc-1', true)");
  const mine = (await as("authenticated", Ow, "select public.my_profile() p")).rows[0].p;
  ok("a hidden badge leaves the page but not the owner's list", (await view(null)).badges.length === 0
    && mine.badges.length === 1 && mine.badges[0].hidden === true && mine.bio === kept && mine.visibility === "link");
  await as("authenticated", Ow, "select public.profile_hide_badge('my-game:dlc-1', false)");
  ok("and comes back when shown again", (await view(null)).badges.length === 1);
  await fails("an unknown item can't be hidden", "unknown_sku", () =>
    as("authenticated", Ow, "select public.profile_hide_badge('nope', true)"));

  // posts and comments
  const post = async (who, body, guest = false) =>
    (await as("authenticated", who, "select public.profile_post($1) id", [body], guest)).rows[0].id;
  const comment = async (who, p, body) =>
    (await as("authenticated", who, "select public.profile_comment($1, $2) id", [p, body])).rows[0].id;
  const P1 = await post(Ow, "  First post!  ");
  ok("the owner posts on their page", (await postsOf(null))[0].body === "First post!");
  await fails("signed-out visitors can't post", "permission denied", () => as("anon", null, "select public.profile_post('x')"));
  await fails("guests can't", "sign_in_needed", () => post(Gu, "hi", true));
  await fails("a post needs a username to live at", "username_needed", () => post(Nn, "hi"));
  await fails("an empty post is refused", "bad_post", () => post(Ow, " \n "));
  await fails("and a long one", "bad_post", () => post(Ow, "x".repeat(501)));
  const C1 = await comment(Fr, P1, "Nice!");
  await comment(Ow, P1, "Thanks");
  const thread = (await postsOf(St))[0].comments;
  ok("friends and the owner comment, oldest first", thread.length === 2 && thread[0].id === C1 && thread[0].username === "Frenn"
    && thread[0].has_page === false && thread[1].body === "Thanks");
  await fails("strangers can't comment", "friends_only", () => comment(St, P1, "hey"));
  await fails("nor anyone on a post that isn't there", "no_post", () => comment(Fr, 999999, "hey"));
  await fails("an empty comment is refused", "bad_comment", () => comment(Fr, P1, "  "));
  await setVis(Ow, "private");
  await fails("a friend can't comment on a page they can't see", "no_post", () => comment(Fr, P1, "hey"));
  ok("and its posts aren't shown", (await postsOf(Fr)) === null && (await postsOf(Ow)).length === 1);
  await setVis(Ow, "link");
  await as("authenticated", Ow, "select public.block_user($1)", [Fr]);
  ok("a blocked player's comments are hidden", (await postsOf(null))[0].comments.length === 1);
  await as("authenticated", Ow, "select public.unblock_user($1)", [Fr]);
  ok("and back after the block ends", (await postsOf(null))[0].comments.length === 2);
  await fails("blocking ended the friendship, so no more comments", "friends_only", () => comment(Fr, P1, "hey"));
  await as("authenticated", Ow, "select public.friend_request($1)", [Fr]);
  await as("authenticated", Fr, "select public.friend_request($1)", [Ow]);
  await fails("only its writer or the page's owner can take a comment down", "no_comment", () =>
    as("authenticated", St, "select public.profile_comment_delete($1)", [C1]));
  const C2 = await comment(Fr, P1, "Second");
  await as("authenticated", Fr, "select public.profile_comment_delete($1)", [C2]);
  await as("authenticated", Ow, "select public.profile_comment_delete($1)", [C1]);
  ok("the writer and the owner can", (await postsOf(null))[0].comments.length === 1);
  await fails("only the owner can take a post down", "no_post", () =>
    as("authenticated", Fr, "select public.profile_post_delete($1)", [P1]));

  await db.query("insert into public.profile_posts (user_id, body) select $1, 'filler ' || g from generate_series(1, 19) g", [Ow]);
  await fails("20 posts a day", "too_many_posts", () => post(Ow, "one more"));
  const page1 = await postsOf(null);
  const page2 = await postsOf(null, "Owner", page1[9].id);
  ok("posts come 10 at a time, newest first", page1.length === 10 && page1[0].body === "filler 19"
    && page2.length === 10 && page2[0].id < page1[9].id && (await postsOf(null, "Owner", page2[9].id)).length === 0);
  await db.query("delete from public.profile_posts where user_id = $1 and body like 'filler %'", [Ow]);
  await db.query("insert into public.profile_comments (post_id, user_id, body) select $1, $2, 'c' from generate_series(1, 100)", [P1, Fr]);
  await fails("100 comments a day", "too_many_comments", () => comment(Fr, P1, "more"));
  await db.query("update public.profile_comments set created_at = now() - interval '2 days' where user_id = $1", [Fr]);
  await db.query("insert into public.profile_comments (post_id, user_id, body) select $1, $2, 'c' from generate_series(1, 99)", [P1, Ow]);
  await fails("200 on one post", "post_full", () => comment(Fr, P1, "more"));
  await db.query("delete from public.profile_comments where body = 'c'");

  // friends lists and leaderboards say who has a page
  ok("friends lists say whose page can be opened", (await as("authenticated", Fr,
    "select has_page from public.friends_list() where user_id = $1", [Ow])).rows[0].has_page === true);
  await db.query("insert into public.leaderboard_scores (leaderboard_id, user_id, score) values ('my-game:high-score', $1, 5)", [Ow]);
  const board = (await as("authenticated", St, "select username, has_page from public.leaderboard_top('my-game:high-score', 200)")).rows;
  ok("and so do leaderboards", board.find((r) => r.username === "Owner")?.has_page === true
    && board.filter((r) => r.username !== "Owner").every((r) => r.has_page === false));

  // reports
  const report = (who, target, kind, reason, item = null, detail = "") =>
    as("authenticated", who, "select public.profile_report($1, $2, $3, $4, $5)", [target, kind, reason, detail, item]);
  await report(St, Ow, "bio", "offensive", null, "rude");
  await report(St, Ow, "bio", "offensive", null, "again");
  await fails("players can't read reports", "permission denied", () => as("authenticated", St, "select * from public.profile_reports"));
  await fails("nor the admin list", "not_admin", () => as("authenticated", St, "select public.admin_profile_reports()"));
  let queue = (await mod("select public.admin_profile_reports() q")).rows[0].q;
  ok("a report reaches the admin once, with what it said", queue.reports.length === 1 && queue.reports[0].content === kept
    && queue.reports[0].current === kept && queue.reports[0].reporter === "Stranger" && queue.reports[0].detail === "rude");
  ok("the admin queue has no pictures to skim any more", queue.pictures === undefined);
  await fails("nobody reports themself", "bad_report", () => report(Ow, Ow, "bio", "spam"));
  await fails("a reason is one of the list", "bad_report", () => report(St, Ow, "bio", "ugly"));
  await fails("a post report needs the post", "bad_report", () => report(St, Ow, "post", "spam"));
  await fails("and it must be theirs", "nothing_to_report", () => report(St, Fr, "post", "spam", P1));
  await fails("nothing to report is refused", "nothing_to_report", () => report(St, Fr, "bio", "spam"));
  await fails("a premade picture is nothing to report", "bad_report", () => report(St, Ow, "picture", "offensive"));
  await fails("signed-out visitors can't report", "permission denied", () =>
    as("anon", null, "select public.profile_report($1, 'bio', 'spam')", [Ow]));
  await report(St, Ow, "post", "spam", P1);
  const C3 = await comment(Fr, P1, "a comment to report");
  await report(St, Fr, "comment", "harassment", C3);
  await report(St, Ow, "name", "impersonation");
  queue = (await mod("select public.admin_profile_reports() q")).rows[0].q;
  ok("every kind can be reported", queue.reports.map((r) => r.kind).join() === "bio,post,comment,name"
    && queue.reports[3].content === "@Owner");
  await db.query(`insert into public.profile_reports (target, kind, content, reason, reporter, open)
    select $1, 'bio', 'x', 'spam', $2, false from generate_series(1, 16)`, [Fr, St]);
  await report(St, Fr, "name", "spam");
  ok("20 reports a day from one player, then quietly no more", (await db.query(
    "select count(*)::int n from public.profile_reports where reporter = $1 and kind = 'name' and target = $2", [St, Fr])).rows[0].n === 0);
  await db.query("delete from public.profile_reports where content = 'x'");

  // an admin takes things down
  const bioReport = queue.reports[0].id;
  await mod("select public.admin_profile_remove($1, 'bio')", [Ow]);
  ok("removing a bio clears it and closes its reports", (await row(Ow)).bio === ""
    && (await db.query("select open from public.profile_reports where id = $1", [bioReport])).rows[0].open === false);
  await mod("select public.admin_profile_remove($1, 'post', $2)", [Ow, P1]);
  ok("removing a post takes its comments and their reports", (await postsOf(null)).length === 0
    && (await db.query("select count(*)::int n from public.profile_reports where open and kind in ('post', 'comment')")).rows[0].n === 0);
  await mod("select public.admin_profile_remove($1, 'picture')", [Ow]);
  ok("removing a picture clears it", (await row(Ow)).avatar_url === null
    && (await db.query("select picture from public.profiles where id = $1", [Ow])).rows[0].picture === null);
  const nameReport = (await mod("select public.admin_profile_reports() q")).rows[0].q.reports.find((r) => r.kind === "name").id;
  await mod("select public.admin_profile_report_close($1)", [nameReport]);
  await fails("a dismissed report can't be closed twice", "no_open_report", () =>
    mod("select public.admin_profile_report_close($1)", [nameReport]));
  await fails("a post removal needs the post", "bad_remove", () => mod("select public.admin_profile_remove($1, 'post')", [Ow]));
  await fails("players can't remove things", "not_admin", () =>
    as("authenticated", St, "select public.admin_profile_remove($1, 'bio')", [Ow]));
  const front = (await mod("select public.admin_overview() o")).rows[0].o;
  ok("it's all in the admin log, and the front page counts open reports", front.log.slice(0, 4).map((l) => l.action).join() ===
    "profile_report_dismissed,profile_remove,profile_remove,profile_remove" && front.profile_reports === 0
    && front.log[1].detail.kind === "picture" && front.log[3].detail.content === kept);

  // a profile ban
  await mod("select public.admin_set_ban($1, 'monteworks', true, 24, 'Spam on your page')", [Ow]);
  await fails("a profile ban stops posts", "profile_banned", () => post(Ow, "still here"));
  await fails("and bios", "profile_banned", () => as("authenticated", Ow, "select public.profile_set_bio('hi')"));
  await fails("and name changes", "profile_banned", () =>
    as("authenticated", Ow, "update public.profiles set display_name = 'New Me' where id = $1", [Ow]));
  await fails("and picture changes", "profile_banned", () => as("authenticated", Ow, "select public.profile_set_picture('Owl')"));
  const P2 = await post(Fr, "a post by Frenn");
  await fails("and comments", "profile_banned", () => comment(Ow, P2, "hi"));
  const banned = await view(Ow);
  ok("the page says so", banned.viewer.can_post === false && banned.viewer.can_comment === false);
  ok("the owner sees when it ends", (await as("authenticated", Ow, "select public.my_profile() p")).rows[0].p.banned_until !== null);
  ok("it is one of their bans", (await as("authenticated", Ow, "select product_id, reason from public.my_bans()")).rows
    .some((b) => b.product_id === "monteworks" && b.reason === "Spam on your page"));
  ok("it isn't listed as a game played", (await view(null)).games.every((g) => g.id !== "monteworks"));
  const appeal = (await as("authenticated", Ow, "select public.ban_appeal('monteworks', 'Sorry') id")).rows[0].id;
  ok("the admin player view shows it", (await mod("select public.admin_player($1) p", [Ow])).rows[0].p.social.ban.reason
    === "Spam on your page");
  await mod("select public.admin_answer_appeal($1, true)", [appeal]);
  const P3 = await post(Ow, "back again");
  ok("and an accepted appeal lifts it", Number(P3) > 0);
  await comment(Fr, P3, "Welcome back");

  // the admin's view of a player, and the player's own copy of their data
  const social = (await mod("select public.admin_player($1) p", [Ow])).rows[0].p.social;
  ok("the admin player view shows the page's parts", social.visibility === "link" && social.posts === 1 && social.ban === null);
  const exported = (await as("authenticated", Fr, "select public.account_export() e")).rows[0].e;
  ok("download my data has posts, comments and reports sent", exported.posts.length === 1 && exported.comments.length === 1
    && exported.comments[0].post_owner === "Owner" && Array.isArray(exported.reports_sent) && exported.profile.bio === "");
  ok("and the reports the player sent", (await as("authenticated", St, "select public.account_export() e")).rows[0].e.reports_sent.length === 4);
  ok("the old versions aren't callable", (await db.query(`select count(*)::int n from information_schema.routine_privileges
    where routine_name in ('account_export_base', 'admin_player_base', 'admin_overview_base')
      and grantee in ('anon', 'authenticated', 'PUBLIC')`)).rows[0].n === 0);

  // a name taken down
  await mod("select public.admin_profile_remove($1, 'name')", [Ow]);
  ok("removing a name takes the page down until there's a new one", (await view(null)) === null
    && (await db.query("select username from public.profiles where id = $1", [Ow])).rows[0].username === null);
}

// --- name in lights (20261219000100): games in the spotlight, page designs, pinned posts
{
  const file = readFileSync(join(dir, "20261219000100_name_in_lights.sql"), "utf8");
  await db.exec("insert into public.products (id, name) values ('kill-comedy', 'Kill Comedy'), ('scary-night', 'Scary Night') on conflict do nothing");
  const games = file.slice(file.indexOf("-- 4. The games so far"));
  await db.exec(games);
  await db.exec(games);
  ok("the games' rows go in once their products exist, and only once", (await db.query(
    "select (select count(*) from public.game_stats where product_id = 'kill-comedy')::int s, (select count(*) from public.game_ranks)::int r")).rows[0].r === 5);

  const make = async (email, username) => {
    const id = (await db.query("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
    await as("authenticated", id, "update public.profiles set username = $2, visibility = 'link' where id = $1", [id, username]);
    return id;
  };
  const Act = await make("act@x.test", "The_Act");
  const Fan = await make("fan@x.test", "The_Fan");
  const view = async (who) =>
    (await as(who ? "authenticated" : "anon", who, "select public.public_profile('The_Act') p")).rows[0].p;
  const design = async (value, who = Act) =>
    (await as("authenticated", who, "select public.profile_set_design($1) d", [JSON.stringify(value)])).rows[0].d;
  const record = (data, product = "kill-comedy") => db.query(
    `insert into public.game_characters (product_id, user_id, data, version) values ($1, $2, $3, 1)
     on conflict (product_id, user_id) do update set data = excluded.data, updated_at = now()`, [product, Act, JSON.stringify(data)]);
  const game = (page, id = "kill-comedy") => page.games.find((g) => g.id === id);
  const stat = (page, id) => game(page).stats.find((s) => s.id === id)?.value;

  // careers: the rungs are the game's own rules (CareerRules.cs, NeedsFor)
  ok("someone who has played nothing has no games and no spotlight", (await view(null)).games.length === 0 && (await view(null)).spotlight === null);
  const rungs = [
    [{}, "Open Micer", 0],
    [{ stage: { sets: 2 } }, "Open Micer", 66],
    [{ stage: { sets: 3 } }, "Opener", 18],
    [{ stage: { sets: 50, kills: 1 } }, "Opener", 75],
    [{ stage: { sets: 8, kills: 2 } }, "Middle", 25],
    [{ stage: { sets: 18, kills: 6 }, career: { hotRooms: 0 } }, "Middle", 66],
    [{ stage: { sets: 18, kills: 6 }, career: { hotRooms: 4 } }, "Feature", 47],
    [{ stage: { sets: 35, kills: 15, goldenTickets: 0 }, career: { hotRooms: 1, ovations: 0, tickets: 0 } }, "Feature", 75],
    [{ stage: { sets: 35, kills: 15, goldenTickets: 1 }, career: { hotRooms: 1 } }, "Headliner", null],
    [{ stage: { sets: 35, kills: 15 }, career: { hotRooms: 1, ovations: 1 } }, "Headliner", null],
    // a rung further up never counts while one below is missing
    [{ stage: { sets: 2, kills: 20 }, career: { hotRooms: 3, ovations: 3 } }, "Open Micer", 66],
  ];
  for (const [data, name, progress] of rungs) {
    await record(data);
    const career = game(await view(null)).career;
    ok(`career: ${JSON.stringify(data)} is ${name}`, career.name === name && career.progress === progress
      && career.steps[career.step] === name && career.steps.length === 5 && (career.needs.length === 0) === (name === "Headliner"),
      JSON.stringify(career));
  }
  await record({ stage: { sets: "lots", kills: null, bombs: [4], tips: {} } });
  ok("numbers that aren't numbers count as 0", stat(await view(null), "sets") === 0 && stat(await view(null), "kills") === 0
    && stat(await view(null), "bombs") === 0);
  await record({ stage: { sets: 12, kills: 3, bombs: 5, tomatoes: 40, bestHeat: 91, tipsEarned: 310 }, cash: 99999, isDeveloper: true, notes: ["my secret joke"] });
  const page = await view(null);
  ok("a page shows the game's numbers", stat(page, "sets") === 12 && stat(page, "best-heat") === 91 && stat(page, "tomatoes") === 40
    && game(page).colour === "#ff4638" && game(page).link === "https://monteworks.com/KillComedy");
  ok("and nothing else from the record", !/99999|secret joke|isDeveloper|cash/.test(JSON.stringify(page)));
  ok("the older parts of the page are as they were", page.games[0].name === "Kill Comedy" && page.viewer === null && Array.isArray(page.badges)
    && page.visibility === "link" && page.member_since && page.online === false);

  // which game leads
  ok("the game played last leads", page.spotlight === "kill-comedy");
  await db.query("insert into public.product_plays (user_id, product_id) values ($1, 'scary-night'), ($1, 'my-game')", [Act]);
  ok("one only opened doesn't take over from one with a record", (await view(null)).spotlight === "kill-comedy");
  await record({ x: 1 }, "scary-night");
  await db.query("update public.game_characters set updated_at = now() - interval '1 day' where user_id = $1 and product_id = 'kill-comedy'", [Act]);
  ok("any game can lead, not only one", (await view(null)).spotlight === "scary-night");
  await db.query("update public.profiles set last_seen_at = now(), current_product = 'my-game' where id = $1", [Act]);
  ok("the game they're in now comes first", (await view(null)).spotlight === "my-game");
  await db.query("update public.profiles set last_seen_at = null, current_product = null where id = $1", [Act]);
  ok("a game without rows of its own still has a card", game(await view(null), "my-game").name === "My Game"
    && game(await view(null), "my-game").colour === null && game(await view(null), "my-game").stats.length === 0);
  await design({ spotlight: "kill-comedy" });
  ok("a player can choose which", (await view(null)).spotlight === "kill-comedy");
  await design({ spotlight: "none" });
  ok("or none", (await view(null)).spotlight === null);
  await design({ spotlight: "tomato-toss" });
  ok("a chosen game they haven't played doesn't lead", (await view(null)).spotlight === null);
  ok("only the owner is told which would lead by itself", (await view(null)).auto_spotlight === null && (await view(Fan)).auto_spotlight === null
    && (await view(Act)).auto_spotlight === "scary-night");

  // the design
  const full = { backdrop: "curtain", dim: "light", font: "deco", size: "huge", sign: "gold", light: "pink", frame: "tube", motion: "still",
    opener: "sold-out", picture: "star", panel: "lit", text: "book", caps: false, tilt: true, centred: false, spotlight: "auto",
    order: ["posts", "spotlight", "pins", "games", "boards"], numbers: true, bad_nights: true, games: true, pins: true, boards: true };
  const kept = await design(full);
  ok("a design is kept as chosen, and everyone sees it", JSON.stringify(Object.entries(kept).sort()) === JSON.stringify(Object.entries(full).sort())
    && (await view(null)).design.font === "deco" && (await as("authenticated", Act, "select public.my_profile() p")).rows[0].p.design.size === "huge");
  for (const [name, bad] of [
    ["a font nobody made", { font: "Comic Sans" }], ["styles of another kind", { font: "curtain" }], ["a stranger key", { css: "body{}" }],
    ["markup", { opener: "<b>hi</b>" }], ["a number for a word", { size: 4 }], ["a word for a switch", { caps: "yes" }],
    ["a part missing from the order", { order: ["posts", "spotlight", "pins", "games"] }],
    ["a part twice", { order: ["posts", "posts", "spotlight", "pins", "games"] }], ["an unknown part", { order: ["posts", "x", "spotlight", "pins", "games"] }],
    ["an order that isn't a list", { order: "posts" }], ["a website in the spotlight", { spotlight: "monteworks" }], ["no such game", { spotlight: "nope" }],
    ["nothing at all for a style", { font: null }], ["a list", []], ["a word", "x"], ["something huge", { font: "x".repeat(5000) }],
  ]) {
    await fails(`a design refuses ${name}`, "bad_design", () => design(bad));
  }
  ok("a refused design changes nothing", (await view(null)).design.font === "deco");
  await db.query("update public.profile_styles set active = false where kind = 'font' and id = 'deco'");
  ok("a style switched off later drops out of the pages that use it", (await view(null)).design.font === undefined
    && (await view(null)).design.size === "huge");
  await fails("and can't be chosen any more", "bad_design", () => design({ font: "deco" }));
  await db.query("update public.profile_styles set active = true where kind = 'font' and id = 'deco'");
  await fails("signed-out visitors have no design", "permission denied", () => as("anon", null, "select public.profile_set_design('{}')"));
  await fails("guests don't either", "sign_in_needed", () => as("authenticated", Act, "select public.profile_set_design('{}')", [], true));
  await fails("the design can't be written around the rules", "permission denied", () =>
    as("authenticated", Act, "update public.profiles set design = '{\"css\": \"x\"}' where id = $1", [Act]));
  await fails("nor read from the profiles table", "permission denied", () => as("authenticated", Fan, "select design from public.profiles"));
  await fails("players can't add styles", "permission denied", () =>
    as("authenticated", Act, "insert into public.profile_styles (kind, id, name, sort) values ('font', 'mine', 'Mine', 99)"));
  await fails("or change a game's numbers", "permission denied", () => as("authenticated", Act, "update public.game_stats set label = 'x'"));
  await fails("or read a record through the helpers", "permission denied", () =>
    as("authenticated", Fan, "select public.game_card($1, 'kill-comedy', true, true)", [Act]));
  ok("an empty design is the default one", JSON.stringify(await design({})) === "{}");

  // what's left off a page is never sent to anyone else
  await db.query("insert into public.entitlements (user_id, sku_id, source) values ($1, 'my-game:dlc-1', 'unlock')", [Act]);
  await db.query("insert into public.leaderboard_scores (leaderboard_id, user_id, score) values ('my-game:high-score', $1, 77)", [Act]);
  await design({ spotlight: "kill-comedy", bad_nights: false });
  ok("the bad nights can be left off", stat(await view(null), "sets") === 12 && stat(await view(null), "bombs") === undefined
    && stat(await view(Fan), "tomatoes") === undefined);
  ok("the owner still gets them, for the designer", stat(await view(Act), "bombs") === 5);
  ok("nobody else is told that something was left off", Object.keys((await view(Fan)).design).length === 0
    && (await view(Act)).design.bad_nights === false);
  await design({ spotlight: "kill-comedy", numbers: false });
  ok("so can every number, and the career", game(await view(Fan)).stats.length === 0 && game(await view(Fan)).career === null
    && game(await view(Act)).career.name === "Middle");
  await design({ spotlight: "kill-comedy", games: false, pins: false, boards: false });
  const bare = await view(Fan);
  ok("and games, badges and leaderboard places", bare.games.length === 1 && bare.games[0].id === "kill-comedy" && bare.badges.length === 0 && bare.ranks.length === 0);
  const own = await view(Act);
  ok("which the owner still gets", own.games.length === 3 && own.badges.length === 1 && own.ranks.length === 1);
  await design({ spotlight: "none", games: false });
  ok("with no spotlight either, no game is named", (await view(null)).games.length === 0);
  await design({});

  // pinned posts
  const post = async (body, who = Act) => (await as("authenticated", who, "select public.profile_post($1) id", [body])).rows[0].id;
  const pin = (id, who = Act) => as("authenticated", who, "select public.profile_pin_post($1)", [id]);
  const first = await post("Pin me");
  const second = await post("Newer");
  const theirs = await post("Not yours", Fan);
  ok("nothing is pinned at first", (await view(null)).pinned === null);
  await pin(first);
  ok("a pinned post comes with the page", (await view(null)).pinned.body === "Pin me" && Array.isArray((await view(null)).pinned.comments));
  ok("and is still in the list", (await as("anon", null, "select public.profile_posts('The_Act') p")).rows[0].p.map((p) => p.id).join() === `${second},${first}`);
  await pin(second);
  ok("one at a time", (await view(null)).pinned.body === "Newer");
  await fails("only your own", "no_post", () => pin(theirs));
  await fails("and only signed in", "permission denied", () => as("anon", null, "select public.profile_pin_post($1)", [first]));
  await as("authenticated", Act, "select public.profile_post_delete($1)", [second]);
  ok("deleting a pinned post unpins it", (await view(null)).pinned === null);
  await pin(first);
  await pin(null);
  ok("and it can be unpinned", (await view(null)).pinned === null);

  // the rest of the rules still hold
  await as("authenticated", Act, "update public.profiles set visibility = 'private' where id = $1", [Act]);
  ok("a private page is still nobody else's", (await view(null)) === null && (await view(Fan)) === null && (await view(Act)).id === Act);
  ok("the design is in the account's data file", (await as("authenticated", Act, "select public.account_export() e")).rows[0].e.profile.design !== undefined);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
