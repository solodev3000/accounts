import { NextResponse, type NextRequest } from 'next/server'
import { env } from '@/lib/env'
import { safeNext } from '@/lib/paths'
import {
  GOOGLE_COOKIE_OPTIONS,
  GOOGLE_REDIRECT,
  randomToken,
  sha256,
  googleCookie,
  type GoogleAttempt,
} from '@/lib/google'

// Starts a Google sign-in, or with ?link=1 adds Google to the signed-in account.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const link = params.get('link') === '1'

  // Linking may only be started by a button on this site, never by a link from another one.
  if (link && request.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.redirect(`${env.siteUrl}/account`)
  }

  const attempt: GoogleAttempt = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
    next: safeNext(params.get('next')),
    link,
  }

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: GOOGLE_REDIRECT,
    response_type: 'code',
    scope: 'openid email profile',
    state: attempt.state,
    // Supabase hashes the plain nonce itself and compares it with the one in the ID token.
    nonce: await sha256(attempt.nonce, 'hex'),
    code_challenge: await sha256(attempt.verifier, 'base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()

  const response = NextResponse.redirect(url)
  response.headers.set('Cache-Control', 'no-store')
  response.cookies.set(googleCookie(attempt.state)!, JSON.stringify(attempt), GOOGLE_COOKIE_OPTIONS)
  return response
}
