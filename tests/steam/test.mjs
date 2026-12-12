// Tests for the "Sign in through Steam" reply check in supabase/functions/_shared/steam-openid.ts.
// Run: npm test in tests/steam (Node 24 loads the .ts file directly; no install needed)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STEAM_OPENID_ENDPOINT,
  checkAssertion,
  checkAuthenticationBody,
  isValidResponse,
  nonceTime,
  openIdParams,
  returnToAllowed,
  verifySteamAssertion,
} from "../../supabase/functions/_shared/steam-openid.ts";

const CALLBACK = "https://accounts.monteworks.com/auth/steam/callback";
const ALLOWED = [CALLBACK];
const STEAM_ID = "76561197960287930";
const NOW = Date.parse("2026-12-10T12:00:30Z");

// A reply shaped like the ones Steam sends.
function reply(overrides = {}) {
  const params = {
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "id_res",
    "openid.op_endpoint": STEAM_OPENID_ENDPOINT,
    "openid.claimed_id": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    "openid.identity": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    "openid.return_to": `${CALLBACK}?state=abc`,
    "openid.response_nonce": "2026-12-10T12:00:00Zq0Vb2hYpRk1Hc2bcJ8hJpzm4qcQ=",
    "openid.assoc_handle": "1234567890",
    "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
    "openid.sig": "W0u5DRbtHE1GG0ZKXjerUZDUGmc=",
    ...overrides,
  };
  for (const [key, value] of Object.entries(params)) if (value === undefined) delete params[key];
  return params;
}

function steamSays(text, ok = true) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok, text: async () => text };
  };
  return { fetch, calls };
}

function nonceStore() {
  const seen = new Set();
  return async (nonce) => (seen.has(nonce) ? false : (seen.add(nonce), true));
}

test("a good reply gives the SteamID64 and nonce", () => {
  const result = checkAssertion(reply(), ALLOWED, NOW);
  assert.deepEqual(result, { steamId: STEAM_ID, nonce: reply()["openid.response_nonce"] });
});

test("replies are refused when the basics are wrong", () => {
  const cases = {
    bad_namespace: { "openid.ns": "http://openid.net/signon/1.1" },
    not_a_sign_in: { "openid.mode": "cancel" },
    wrong_provider: { "openid.op_endpoint": "https://evil.example/openid/login" },
  };
  for (const [error, overrides] of Object.entries(cases)) {
    assert.deepEqual(checkAssertion(reply(overrides), ALLOWED, NOW), { error }, error);
  }
});

test("the identity must be a Steam profile and match claimed_id", () => {
  const bad = [
    { "openid.claimed_id": "https://evil.example/openid/id/76561197960287930" },
    { "openid.claimed_id": "http://steamcommunity.com/openid/id/76561197960287930" },
    { "openid.claimed_id": "https://steamcommunity.com/openid/id/123" },
    { "openid.claimed_id": "https://steamcommunity.com/openid/id/76561197960287930/extra" },
    { "openid.identity": "https://steamcommunity.com/openid/id/76561197960287931" },
    { "openid.claimed_id": undefined },
  ];
  for (const overrides of bad) {
    assert.deepEqual(checkAssertion(reply(overrides), ALLOWED, NOW), { error: "bad_identity" }, JSON.stringify(overrides));
  }
});

test("the reply must be addressed to our callback", () => {
  const bad = [
    "https://evil.example/auth/steam/callback?state=abc",
    "https://accounts.monteworks.com.evil.example/auth/steam/callback",
    "https://accounts.monteworks.com/auth/steam/callback/other",
    "http://accounts.monteworks.com/auth/steam/callback",
    "https://user@accounts.monteworks.com/auth/steam/callback",
    "https://accounts.monteworks.com/auth/steam/callback#x",
    "not a url",
  ];
  for (const returnTo of bad) {
    assert.deepEqual(
      checkAssertion(reply({ "openid.return_to": returnTo }), ALLOWED, NOW),
      { error: "wrong_return_to" },
      returnTo,
    );
  }
  assert.equal(returnToAllowed(`${CALLBACK}?state=xyz`, ALLOWED), true);
  assert.equal(returnToAllowed(CALLBACK, ["not a url", CALLBACK]), true);
});

test("old, future and malformed nonces are refused", () => {
  assert.deepEqual(
    checkAssertion(reply({ "openid.response_nonce": "2026-12-10T11:54:00Zold" }), ALLOWED, NOW),
    { error: "stale_reply" },
  );
  assert.deepEqual(
    checkAssertion(reply({ "openid.response_nonce": "2026-12-10T12:05:00Zfuture" }), ALLOWED, NOW),
    { error: "stale_reply" },
  );
  for (const nonce of ["", "garbage", "2026-12-10T12:00:00Z", `2026-12-10T12:00:00Z${"x".repeat(300)}`]) {
    assert.deepEqual(checkAssertion(reply({ "openid.response_nonce": nonce }), ALLOWED, NOW), { error: "bad_nonce" }, nonce);
  }
  assert.equal(nonceTime("2026-12-10T12:00:00Zabc"), Date.parse("2026-12-10T12:00:00Z"));
});

test("the important fields must be signed", () => {
  for (const field of ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"]) {
    const signed = reply()["openid.signed"].split(",").filter((f) => f !== field).join(",");
    assert.deepEqual(checkAssertion(reply({ "openid.signed": signed }), ALLOWED, NOW), { error: "not_signed" }, field);
  }
  assert.deepEqual(checkAssertion(reply({ "openid.sig": undefined }), ALLOWED, NOW), { error: "not_signed" });
  assert.deepEqual(checkAssertion(reply({ "openid.assoc_handle": undefined }), ALLOWED, NOW), { error: "not_signed" });
});

test("Steam is asked with every parameter and mode check_authentication", () => {
  const body = checkAuthenticationBody(reply());
  assert.equal(body.get("openid.mode"), "check_authentication");
  assert.equal(body.get("openid.sig"), reply()["openid.sig"]);
  assert.equal(body.get("openid.claimed_id"), reply()["openid.claimed_id"]);
});

test("only an explicit is_valid:true counts", () => {
  assert.equal(isValidResponse("ns:http://specs.openid.net/auth/2.0\nis_valid:true\n"), true);
  assert.equal(isValidResponse("ns:http://specs.openid.net/auth/2.0\r\nis_valid:true\r\n"), true);
  assert.equal(isValidResponse("ns:http://specs.openid.net/auth/2.0\nis_valid:false\n"), false);
  assert.equal(isValidResponse("is_valid:truex"), false);
  assert.equal(isValidResponse("<html>is_valid:true</html>"), false);
  assert.equal(isValidResponse(""), false);
});

test("openIdParams keeps only openid.* strings", () => {
  const params = openIdParams({ "openid.mode": "id_res", state: "abc", "openid.x": 5, "openid.long": "x".repeat(3000) });
  assert.deepEqual(params, { "openid.mode": "id_res" });
  const fromQuery = openIdParams(new URLSearchParams("openid.mode=id_res&next=/account"));
  assert.deepEqual(fromQuery, { "openid.mode": "id_res" });
});

test("verify: Steam confirms, the nonce is claimed, the SteamID comes back", async () => {
  const steam = steamSays("ns:http://specs.openid.net/auth/2.0\nis_valid:true\n");
  const result = await verifySteamAssertion(reply(), { allowedReturnTo: ALLOWED, claimNonce: nonceStore(), fetch: steam.fetch, now: NOW });
  assert.equal(result.steamId, STEAM_ID);
  assert.equal(steam.calls.length, 1);
  assert.equal(steam.calls[0].url, STEAM_OPENID_ENDPOINT);
  assert.equal(steam.calls[0].init.method, "POST");
  assert.equal(new URLSearchParams(steam.calls[0].init.body).get("openid.mode"), "check_authentication");
});

test("verify: the same reply signs in only once", async () => {
  const steam = steamSays("is_valid:true\n");
  const claimNonce = nonceStore();
  const options = { allowedReturnTo: ALLOWED, claimNonce, fetch: steam.fetch, now: NOW };
  assert.equal((await verifySteamAssertion(reply(), options)).steamId, STEAM_ID);
  assert.deepEqual(await verifySteamAssertion(reply(), options), { error: "reply_used" });
});

test("verify: a reply Steam does not confirm is refused and its nonce is not stored", async () => {
  let claimed = 0;
  const claimNonce = async () => (claimed++, true);
  for (const steam of [steamSays("is_valid:false\n"), steamSays("is_valid:true\n", false)]) {
    const result = await verifySteamAssertion(reply(), { allowedReturnTo: ALLOWED, claimNonce, fetch: steam.fetch, now: NOW });
    assert.deepEqual(result, { error: "steam_rejected" });
  }
  assert.equal(claimed, 0);
});

test("verify: a forged reply never reaches Steam", async () => {
  const steam = steamSays("is_valid:true\n");
  const result = await verifySteamAssertion(reply({ "openid.return_to": "https://evil.example/cb" }), {
    allowedReturnTo: ALLOWED,
    claimNonce: nonceStore(),
    fetch: steam.fetch,
    now: NOW,
  });
  assert.deepEqual(result, { error: "wrong_return_to" });
  assert.equal(steam.calls.length, 0);
});
