import { NextResponse, type NextRequest } from 'next/server'
import { env } from '@/lib/env'
import { safeNext } from '@/lib/paths'
import { randomToken } from '@/lib/google'
import { STEAM_COOKIE_OPTIONS, steamCookie, steamLoginUrl, type SteamAttempt } from '@/lib/steam'

// Starts a Steam sign-in, or with ?link=1 adds Steam to the signed-in account.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const link = params.get('link') === '1'

  // Linking may only be started by a button on this site, never by a link from another one.
  if (link && request.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.redirect(`${env.siteUrl}/account`)
  }

  const attempt: SteamAttempt = { state: randomToken(), next: safeNext(params.get('next')), link }

  const response = NextResponse.redirect(steamLoginUrl(attempt.state))
  response.headers.set('Cache-Control', 'no-store')
  response.cookies.set(steamCookie(attempt.state)!, JSON.stringify(attempt), STEAM_COOKIE_OPTIONS)
  return response
}
