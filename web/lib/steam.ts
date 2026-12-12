import { env } from '@/lib/env'

// "Sign in through Steam" is OpenID 2.0, which Supabase does not offer. /auth/steam sends the
// browser to Steam; /auth/steam/callback forwards Steam's reply to the steam-web server function,
// which asks Steam to confirm it and returns a session (or links Steam). Server only.

export const STEAM_OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login'
export const STEAM_RETURN = `${env.siteUrl}/auth/steam/callback`

// One cookie per attempt, named after its state, as with Google (see lib/google.ts).
const STEAM_COOKIE = 'steam-sign-in'
export function steamCookie(state: string): string | null {
  return /^[A-Za-z0-9_-]{43}$/.test(state) ? `${STEAM_COOKIE}.${state}` : null
}
export const STEAM_COOKIE_OPTIONS = {
  httpOnly: true,
  // Lax, not Strict: the browser must send it when Steam links back here.
  sameSite: 'lax' as const,
  secure: env.siteUrl.startsWith('https:'),
  path: '/auth/steam',
  maxAge: 600,
}

export type SteamAttempt = { state: string; next: string; link: boolean }

export function readSteamAttempt(value: string | undefined): SteamAttempt | null {
  try {
    const attempt = JSON.parse(value ?? '') as SteamAttempt
    return typeof attempt?.state === 'string' && attempt.state ? attempt : null
  } catch {
    return null
  }
}

export function steamReturnTo(state: string): string {
  return `${STEAM_RETURN}?state=${encodeURIComponent(state)}`
}

export function steamLoginUrl(state: string): string {
  const url = new URL(STEAM_OPENID_ENDPOINT)
  url.search = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': steamReturnTo(state),
    'openid.realm': env.siteUrl,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
  }).toString()
  return url.toString()
}

export type SteamWebResult = {
  session?: { access_token: string; refresh_token: string }
  linked?: boolean
  error?: string
}

// Calls the steam-web server function. `accessToken` is the member's, for linking.
export async function callSteamWeb(
  action: 'sign_in' | 'link',
  openid: Record<string, string>,
  accessToken?: string,
): Promise<SteamWebResult> {
  const response = await fetch(`${env.supabaseUrl}/functions/v1/steam-web`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: env.supabaseKey,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ action, openid }),
    cache: 'no-store',
  })
  const body = (await response.json().catch(() => ({}))) as SteamWebResult
  return response.ok ? body : { error: body.error ?? `status_${response.status}` }
}
