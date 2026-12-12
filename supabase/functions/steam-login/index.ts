// Sign in with Steam, or attach Steam to the account that is already signed in.
//
// The game gets a ticket from Steam with GetAuthTicketForWebApi("accounts") and posts
// { ticket: "<hex>", app_id: 480 }. Steam confirms who the ticket belongs to.
//   - Called with a signed-in user's access token: links Steam to that account.
//   - Called with only the public key: signs in (creating the account on first use).
//
// Secrets: STEAM_WEB_API_KEY (publisher key), STEAM_APP_IDS (comma-separated allow-list),
// optional SYNTHETIC_EMAIL_DOMAIN.
import { adminClient, corsHeaders, json, mintSession } from "../_shared/auth.ts";
import { findOrCreateSteamUser, linkSteam } from "../_shared/steam.ts";

const TICKET_IDENTITY = "accounts";

async function steamIdFromTicket(ticket: string, appId: number): Promise<string | null> {
  const query = new URLSearchParams({
    key: Deno.env.get("STEAM_WEB_API_KEY")!,
    appid: String(appId),
    ticket,
    identity: TICKET_IDENTITY,
  });
  const res = await fetch(
    `https://partner.steam-api.com/ISteamUserAuth/AuthenticateUserTicket/v1/?${query}`,
  );
  if (!res.ok) return null;

  const params = (await res.json())?.response?.params;
  if (params?.result !== "OK" || typeof params.steamid !== "string") return null;
  if (params.vacbanned || params.publisherbanned) return null;
  return params.steamid;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!Deno.env.get("STEAM_WEB_API_KEY")) return json({ error: "steam_not_configured" }, 500);

  let body: { ticket?: unknown; app_id?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }

  const ticket = body.ticket;
  const appId = Number(body.app_id);
  if (typeof ticket !== "string" || !/^[0-9a-fA-F]{16,8192}$/.test(ticket) || !Number.isInteger(appId)) {
    return json({ error: "bad_request" }, 400);
  }

  const allowedApps = (Deno.env.get("STEAM_APP_IDS") ?? "").split(",").map((s) => s.trim());
  if (!allowedApps.includes(String(appId))) return json({ error: "app_not_allowed" }, 403);

  const steamId = await steamIdFromTicket(ticket, appId);
  if (!steamId) return json({ error: "invalid_ticket" }, 401);

  const admin = adminClient();

  try {
    // A real user token (not the public key) means "link Steam to me".
    const bearer = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const { data: caller } = bearer ? await admin.auth.getUser(bearer) : { data: { user: null } };

    if (caller?.user) {
      const result = await linkSteam(admin, caller.user, steamId);
      return result === "linked" ? json({ linked: true, steam_id: steamId }) : json({ error: result }, 409);
    }

    const userId = await findOrCreateSteamUser(admin, steamId);
    return json({ session: await mintSession(admin, userId) });
  } catch (e) {
    console.error("steam-login", e);
    return json({ error: "server_error" }, 500);
  }
});
