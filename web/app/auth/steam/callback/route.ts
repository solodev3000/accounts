import { cookies } from 'next/headers'
import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import { safeNext } from '@/lib/paths'
import { STEAM_COOKIE_OPTIONS, callSteamWeb, readSteamAttempt, steamCookie, steamReturnTo } from '@/lib/steam'

// Where Steam sends the browser back to. Ends in a session cookie, like /auth/google/callback.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const state = params.get('state') ?? ''
  const cookieStore = await cookies()
  const cookieName = steamCookie(state)
  const attempt = cookieName ? readSteamAttempt(cookieStore.get(cookieName)?.value) : null
  // One use only.
  if (cookieName) cookieStore.set(cookieName, '', { ...STEAM_COOKIE_OPTIONS, maxAge: 0 })

  const next = safeNext(attempt?.next)

  // The reply must be for this attempt: the address Steam was told to return to, with this state.
  if (
    attempt &&
    attempt.state === state &&
    params.get('openid.mode') === 'id_res' &&
    params.get('openid.return_to') === steamReturnTo(state)
  ) {
    try {
      const openid: Record<string, string> = {}
      for (const [key, value] of params) if (key.startsWith('openid.')) openid[key] = value

      const supabase = await createClient()
      if (attempt.link) {
        const {
          data: { session },
        } = await supabase.auth.getSession()
        const result = session ? await callSteamWeb('link', openid, session.access_token) : { error: 'not_signed_in' }
        if (result.linked) return NextResponse.redirect(env.siteUrl + next)
        console.error('steam link', result.error)
      } else {
        const result = await callSteamWeb('sign_in', openid)
        if (result.session) {
          const { error } = await supabase.auth.setSession(result.session)
          if (!error) return NextResponse.redirect(env.siteUrl + next)
          console.error('steam sign-in', error.code, error.message)
        } else {
          console.error('steam sign-in', result.error)
        }
      }
    } catch (error) {
      console.error('steam sign-in', error instanceof Error ? error.message : error)
    }
  }

  return NextResponse.redirect(
    env.siteUrl + (attempt?.link ? '/account?error=link' : `/login?error=oauth&next=${encodeURIComponent(next)}`),
  )
}
