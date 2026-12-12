// Steam on the website: "Sign in through Steam" (OpenID 2.0), linking Steam to a signed-in
// account, and removing it again.
//
// POST { action: "sign_in", openid: { "openid.ns": ..., ... } }
//   The website forwards Steam's reply. Steam confirms it, then the Steam account signs in
//   (made on first use, like the game does). Returns { session }.
// POST { action: "link", openid: {...} } with the member's access token
//   Attaches the Steam account in the reply to the caller. Returns { linked: true }.
// POST { action: "unlink" } with the member's access token
//   Removes Steam, only if the account keeps another way in. Returns { unlinked: true }.
//
// Secrets: optional STEAM_OPENID_RETURN_TO, a comma-separated list of the website callback
// addresses Steam may send replies to (default below). No Steam key is needed for OpenID.
import type { SupabaseClient, User } from "npm:@supabase/supabase-js@2";
import { adminClient, corsHeaders, json, mintSession } from "../_shared/auth.ts";
import { findOrCreateSteamUser, linkSteam } from "../_shared/steam.ts";
import { openIdParams, verifySteamAssertion } from "../_shared/steam-openid.ts";

const allowedReturnTo = (
  Deno.env.get("STEAM_OPENID_RETURN_TO") ?? "https://accounts.monteworks.com/auth/steam/callback"
).split(",").map((s) => s.trim()).filter(Boolean);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: { action?: unknown; openid?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const action = body.action;
  if (action !== "sign_in" && action !== "link" && action !== "unlink") return json({ error: "bad_request" }, 400);

  const admin = adminClient();

  try {
    // Linking and removing act on the caller, so they need the member's own access token.
    let user: User | null = null;
    if (action !== "sign_in") {
      const bearer = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const { data } = bearer ? await admin.auth.getUser(bearer) : { data: { user: null } };
      user = data?.user ?? null;
      if (!user || user.is_anonymous) return json({ error: "not_signed_in" }, 401);
    }

    if (action === "unlink") return await unlink(admin, user!, req);

    if (!body.openid || typeof body.openid !== "object") return json({ error: "bad_request" }, 400);
    const verified = await verifySteamAssertion(openIdParams(body.openid as Record<string, unknown>), {
      allowedReturnTo,
      claimNonce: async (nonce) => {
        const { data, error } = await admin.rpc("steam_openid_nonce_claim", { p_nonce: nonce });
        if (error) throw error;
        return data === true;
      },
      fetch: (url, init) => fetch(url, init),
    });
    if ("error" in verified) {
      console.warn("steam-web", action, verified.error);
      return json({ error: "invalid_reply" }, 401);
    }

    if (action === "link") {
      const result = await linkSteam(admin, user!, verified.steamId);
      return result === "linked" ? json({ linked: true }) : json({ error: result }, 409);
    }

    const userId = await findOrCreateSteamUser(admin, verified.steamId);
    return json({ session: await mintSession(admin, userId) });
  } catch (e) {
    console.error("steam-web", action, e);
    return json({ error: "server_error" }, 500);
  }
});

async function unlink(admin: SupabaseClient, user: User, req: Request): Promise<Response> {
  // A session handed to a game or another site may not change how the account signs in.
  const sessionId = sessionIdOf(req.headers.get("Authorization") ?? "");
  if (sessionId) {
    const { data: handoff, error } = await admin
      .from("handoff_sessions")
      .select("session_id")
      .eq("session_id", sessionId)
      .maybeSingle();
    if (error) throw error;
    if (handoff) return json({ error: "handoff_session" }, 403);
  }

  // Another way in: a real email (codes, password) or a linked Google or Discord.
  const email = user.email ?? "";
  const hasEmail = email !== "" && !email.toLowerCase().endsWith(".invalid");
  const hasOAuth = (user.identities ?? []).some((identity) => identity.provider !== "email");
  if (!hasEmail && !hasOAuth) return json({ error: "last_sign_in_method" }, 409);

  const { error } = await admin.from("platform_links").delete().eq("user_id", user.id).eq("platform", "steam");
  if (error) throw error;
  return json({ unlinked: true });
}

// The session id inside an access token ("session_id" claim). getUser has already checked the
// token, so it is only read here.
function sessionIdOf(authorization: string): string | null {
  const part = authorization.replace(/^Bearer\s+/i, "").split(".")[1] ?? "";
  try {
    const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const id = JSON.parse(atob(padded))?.session_id;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}
