// Accounts created through Steam get a placeholder address ending in ".invalid".
// Everywhere in the UI that counts as having no email.
export function realEmail(email: string | null | undefined): string | null {
  if (!email || email.toLowerCase().endsWith('.invalid')) return null
  return email
}

export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/

export const OAUTH_PROVIDERS = [
  { id: 'google', name: 'Google' },
  // Apple is left out until there is a paid Apple Developer membership: { id: 'apple', name: 'Apple' }
  { id: 'discord', name: 'Discord' },
] as const

export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number]['id']

// The "Continue with ..." buttons. Steam is not a Supabase provider: it runs on this site's
// own routes (see lib/steam.ts) and is stored in platform_links, not in the user's identities.
export const SIGN_IN_PROVIDERS = [...OAUTH_PROVIDERS, { id: 'steam', name: 'Steam' }] as const

export type SignInProviderId = (typeof SIGN_IN_PROVIDERS)[number]['id']

export function providerName(id: string): string {
  if (id === 'email') return 'Email'
  return SIGN_IN_PROVIDERS.find((p) => p.id === id)?.name ?? id
}

export function callbackUrl(siteUrl: string, next: string): string {
  return `${siteUrl}/auth/callback?next=${encodeURIComponent(next)}`
}
