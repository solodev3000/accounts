// Steam accounts, shared by steam-login (the game) and steam-web (the website).
// A Steam account is found through public.platform_links (platform 'steam', SteamID64).
import type { SupabaseClient, User } from "npm:@supabase/supabase-js@2";

const syntheticDomain = Deno.env.get("SYNTHETIC_EMAIL_DOMAIN") ?? "steam.invalid";

// Random, not derived from the Steam ID, so nobody can register the address in advance
// and block that Steam account from signing in. Steam accounts are found via platform_links.
export function syntheticEmail(): string {
  return `steam_${crypto.randomUUID().replaceAll("-", "")}@${syntheticDomain}`;
}

export async function steamOwner(admin: SupabaseClient, steamId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("platform_links")
    .select("user_id")
    .eq("platform", "steam")
    .eq("platform_user_id", steamId)
    .maybeSingle();
  if (error) throw error;
  return (data?.user_id as string | undefined) ?? null;
}

// The account this Steam ID signs in to, made on first use.
export async function findOrCreateSteamUser(admin: SupabaseClient, steamId: string): Promise<string> {
  const existing = await steamOwner(admin, steamId);
  if (existing) return existing;

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: syntheticEmail(),
    email_confirm: true,
    user_metadata: { steam_id: steamId },
  });
  if (createError || !created?.user) throw createError ?? new Error("could_not_create_user");

  const { error: insertError } = await admin
    .from("platform_links")
    .insert({ user_id: created.user.id, platform: "steam", platform_user_id: steamId });
  if (insertError) throw insertError;
  return created.user.id;
}

export type LinkResult = "linked" | "steam_already_linked" | "account_has_other_steam";

// Attaches a Steam ID to a signed-in account.
export async function linkSteam(admin: SupabaseClient, user: User, steamId: string): Promise<LinkResult> {
  const existing = await steamOwner(admin, steamId);
  if (existing) return existing === user.id ? "linked" : "steam_already_linked";

  const { error: insertError } = await admin
    .from("platform_links")
    .insert({ user_id: user.id, platform: "steam", platform_user_id: steamId });
  if (insertError) {
    // 23505 = unique violation: this account already has a different Steam account.
    if (insertError.code === "23505") return "account_has_other_steam";
    throw insertError;
  }

  // A later Steam sign-in needs an email to create a session; guests get a synthetic one.
  if (!user.email) {
    const { error: updateError } = await admin.auth.admin.updateUserById(user.id, {
      email: syntheticEmail(),
      email_confirm: true,
    });
    if (updateError) throw updateError;
  }
  return "linked";
}
