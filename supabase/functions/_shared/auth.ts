import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

const noStore = { auth: { persistSession: false, autoRefreshToken: false } };

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export function adminClient(): SupabaseClient {
  return createClient(url, serviceKey, noStore);
}

/**
 * Creates a brand-new session for a user without their password.
 * Supabase has no direct "sign in as" call, so this generates a one-time
 * sign-in token for the user's email (no email is sent) and redeems it at once.
 * The user must therefore have an email; Steam-only accounts get a synthetic one.
 */
export async function mintSession(admin: SupabaseClient, userId: string) {
  const { data: found, error: userError } = await admin.auth.admin.getUserById(userId);
  if (userError || !found?.user) throw new Error("unknown_user");

  const email = found.user.email;
  if (!email) throw new Error("user_has_no_email");

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError || !link?.properties?.hashed_token) throw new Error("could_not_create_token");

  // Redeem with a separate client so the admin client never carries a user session.
  const visitor = createClient(url, anonKey, noStore);
  const tokenHash = link.properties.hashed_token;

  let result = await visitor.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
  if (result.error) {
    result = await visitor.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  }
  if (result.error || !result.data.session) throw new Error("could_not_create_session");

  const s = result.data.session;
  return {
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_in: s.expires_in,
    expires_at: s.expires_at,
    token_type: s.token_type,
    user: s.user,
  };
}
