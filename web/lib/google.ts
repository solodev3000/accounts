import { env } from '@/lib/env'

// Google sign-in runs on this site instead of through Supabase's own redirect, so Google's
// screen names our domain. /auth/google sends the browser to Google; /auth/google/callback
// trades the result for an ID token and gives that to Supabase. Server only.

export const GOOGLE_REDIRECT = `${env.siteUrl}/auth/google/callback`
// One cookie per sign-in attempt, named after its state, so two tabs (or a sign-in and a
// link) started at once do not overwrite each other.
const GOOGLE_COOKIE = 'google-sign-in'
export function googleCookie(state: string): string | null {
  return /^[A-Za-z0-9_-]{43}$/.test(state) ? `${GOOGLE_COOKIE}.${state}` : null
}
export const GOOGLE_COOKIE_OPTIONS = {
  httpOnly: true,
  // Lax, not Strict: the browser must send it when Google links back here.
  sameSite: 'lax' as const,
  secure: env.siteUrl.startsWith('https:'),
  path: '/auth/google',
  maxAge: 600,
}

export type GoogleAttempt = { state: string; nonce: string; verifier: string; next: string; link: boolean }

const encoder = new TextEncoder()

export function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

export async function sha256(text: string, encoding: 'hex' | 'base64url'): Promise<string> {
  return Buffer.from(await crypto.subtle.digest('SHA-256', encoder.encode(text))).toString(encoding)
}

export function readAttempt(value: string | undefined): GoogleAttempt | null {
  try {
    const attempt = JSON.parse(value ?? '') as GoogleAttempt
    return attempt?.state && attempt.nonce && attempt.verifier ? attempt : null
  } catch {
    return null
  }
}

export async function exchangeCode(code: string, verifier: string) {
  // Cloudflare secret (wrangler secret put GOOGLE_CLIENT_SECRET), never in a .env file that is built in.
  const secret = process.env.GOOGLE_CLIENT_SECRET
  if (!secret) throw new Error('Missing GOOGLE_CLIENT_SECRET')

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: env.googleClientId,
      client_secret: secret,
      redirect_uri: GOOGLE_REDIRECT,
    }),
  })
  const body = (await response.json()) as { id_token?: string; access_token?: string; error?: string }
  if (!response.ok || !body.id_token) throw new Error(`Google token exchange: ${body.error ?? response.status}`)
  return { token: body.id_token, access_token: body.access_token }
}
