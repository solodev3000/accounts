// Swaps a one-time hand-off code (issued by the central login site) plus its PKCE
// verifier for a fresh session that belongs to the calling game or website.
import { adminClient, corsHeaders, json, mintSession } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: { code?: unknown; code_verifier?: unknown; redirect_uri?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }

  const { code, code_verifier, redirect_uri } = body;
  if (
    typeof code !== "string" || typeof code_verifier !== "string" ||
    typeof redirect_uri !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(code_verifier)
  ) {
    return json({ error: "bad_request" }, 400);
  }

  const admin = adminClient();

  const { data: who, error } = await admin.rpc("handoff_redeem", {
    p_code: code,
    p_code_verifier: code_verifier,
    p_redirect_uri: redirect_uri,
  });
  const userId = (who as { user_id?: string } | null)?.user_id;
  const productId = (who as { product_id?: string } | null)?.product_id;
  if (error || !userId || !productId) return json({ error: "invalid_code" }, 400);

  try {
    const session = await mintSession(admin, userId);

    // Write the session down as a hand-off session before anyone gets it: it may not delete
    // the account, set a password without an emailed code, or start another hand-off.
    // A session that could not be marked is never given out.
    const { error: markError } = await admin.rpc("handoff_session_mark", {
      p_session: sessionIdOf(session.access_token),
      p_user: userId,
      p_product: productId,
    });
    if (markError) throw new Error("could_not_mark_session");

    return json({ session });
  } catch (e) {
    console.error("handoff-exchange", e);
    return json({ error: (e as Error).message }, 500);
  }
});

// The session id inside an access token (its "session_id" claim). The token came straight from
// Supabase Auth a moment ago, so it is read here, not verified.
function sessionIdOf(accessToken: string): string {
  const part = accessToken.split(".")[1] ?? "";
  const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const id = JSON.parse(atob(padded)).session_id;
  if (typeof id !== "string") throw new Error("could_not_mark_session");
  return id;
}
