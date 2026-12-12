// Checks a "Sign in through Steam" reply (OpenID 2.0) and returns the SteamID64 in it.
//
// The website sends the browser to Steam, Steam sends it back to the website's callback with
// openid.* query parameters, and the website forwards those here. Nothing in them is trusted
// until Steam itself confirms the signature (openid.mode=check_authentication).
//
// Plain TypeScript with no Deno APIs, so the Node tests in tests/steam can import it.

export const STEAM_OPENID_ENDPOINT = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656\d{13})$/;
// The fields a reply must have signed (OpenID 2.0 section 10.1).
const MUST_BE_SIGNED = ["op_endpoint", "return_to", "response_nonce", "assoc_handle", "claimed_id", "identity"];
// Replies older than this are refused; the nonce store only needs to remember this long.
export const MAX_REPLY_AGE_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

export type OpenIdParams = Record<string, string>;

export type Assertion = { steamId: string; nonce: string };
export type Failure = { error: string };

// Keeps only openid.* string values, as a plain object.
export function openIdParams(source: Iterable<[string, string]> | Record<string, unknown>): OpenIdParams {
  const entries = Symbol.iterator in Object(source)
    ? Array.from(source as Iterable<[string, string]>)
    : Object.entries(source as Record<string, unknown>);
  const out: OpenIdParams = {};
  for (const [key, value] of entries) {
    if (key.startsWith("openid.") && typeof value === "string" && value.length <= 2048) out[key] = value;
  }
  return out;
}

// True when `returnTo` is one of the allowed callback addresses, ignoring its query string
// (the website puts a per-attempt state there).
export function returnToAllowed(returnTo: string, allowed: string[]): boolean {
  let url: URL;
  try {
    url = new URL(returnTo);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  const base = url.origin + url.pathname;
  return allowed.some((entry) => {
    try {
      const a = new URL(entry);
      return a.origin + a.pathname === base;
    } catch {
      return false;
    }
  });
}

// When the nonce was made, from its leading "YYYY-MM-DDTHH:MM:SSZ".
export function nonceTime(nonce: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)./.exec(nonce);
  if (!match) return null;
  const time = Date.parse(match[1]);
  return Number.isFinite(time) ? time : null;
}

// Every check that needs no network: shape, endpoint, return address, freshness, signed fields.
export function checkAssertion(
  params: OpenIdParams,
  allowedReturnTo: string[],
  now: number,
): Assertion | Failure {
  if (params["openid.ns"] !== OPENID_NS) return { error: "bad_namespace" };
  if (params["openid.mode"] !== "id_res") return { error: "not_a_sign_in" };
  if (params["openid.op_endpoint"] !== STEAM_OPENID_ENDPOINT) return { error: "wrong_provider" };

  const claimed = params["openid.claimed_id"] ?? "";
  const match = CLAIMED_ID.exec(claimed);
  if (!match || params["openid.identity"] !== claimed) return { error: "bad_identity" };

  if (!returnToAllowed(params["openid.return_to"] ?? "", allowedReturnTo)) return { error: "wrong_return_to" };

  const nonce = params["openid.response_nonce"] ?? "";
  const made = nonceTime(nonce);
  if (made === null || nonce.length > 255) return { error: "bad_nonce" };
  if (now - made > MAX_REPLY_AGE_MS || made - now > MAX_CLOCK_SKEW_MS) return { error: "stale_reply" };

  if (!params["openid.assoc_handle"] || !params["openid.sig"]) return { error: "not_signed" };
  const signed = new Set((params["openid.signed"] ?? "").split(","));
  if (MUST_BE_SIGNED.some((field) => !signed.has(field))) return { error: "not_signed" };

  return { steamId: match[1], nonce };
}

// The body that asks Steam whether it really signed these parameters.
export function checkAuthenticationBody(params: OpenIdParams): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) body.set(key, value);
  body.set("openid.mode", "check_authentication");
  return body;
}

// Steam answers in OpenID key-value form ("ns:...\nis_valid:true\n").
export function isValidResponse(text: string): boolean {
  return text.split("\n").some((line) => line.trim() === "is_valid:true");
}

type Fetch = (input: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<
  { ok: boolean; text(): Promise<string> }
>;

// Runs the local checks, then asks Steam. `claimNonce` must record the nonce and return false
// if it was seen before, so one reply can sign in only once.
export async function verifySteamAssertion(
  params: OpenIdParams,
  options: {
    allowedReturnTo: string[];
    claimNonce: (nonce: string) => Promise<boolean>;
    fetch: Fetch;
    now?: number;
  },
): Promise<Assertion | Failure> {
  const checked = checkAssertion(params, options.allowedReturnTo, options.now ?? Date.now());
  if ("error" in checked) return checked;

  const response = await options.fetch(STEAM_OPENID_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: checkAuthenticationBody(params).toString(),
  });
  if (!response.ok || !isValidResponse(await response.text())) return { error: "steam_rejected" };

  // After Steam's answer, so made-up nonces never reach the store.
  if (!(await options.claimNonce(checked.nonce))) return { error: "reply_used" };
  return checked;
}
