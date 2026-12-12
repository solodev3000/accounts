import { cookies } from 'next/headers'
import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import { safeNext } from '@/lib/paths'
import { GOOGLE_COOKIE_OPTIONS, exchangeCode, googleCookie, readAttempt } from '@/lib/google'

// Where Google sends the browser back to. Ends in a session cookie, like /auth/callback.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const code = params.get('code')
  const cookieStore = await cookies()
  const cookieName = googleCookie(params.get('state') ?? '')
  const attempt = cookieName ? readAttempt(cookieStore.get(cookieName)?.value) : null
  // One use only.
  if (cookieName) cookieStore.set(cookieName, '', { ...GOOGLE_COOKIE_OPTIONS, maxAge: 0 })

  const next = safeNext(attempt?.next)

  if (code && attempt && params.get('state') === attempt.state) {
    try {
      const credentials = {
        provider: 'google',
        nonce: attempt.nonce,
        ...(await exchangeCode(code, attempt.verifier)),
      }
      const supabase = await createClient()
      const { error } = attempt.link
        ? await supabase.auth.linkIdentity(credentials)
        : await supabase.auth.signInWithIdToken(credentials)
      if (!error) return NextResponse.redirect(env.siteUrl + next)
      console.error('google sign-in', error.code, error.message)
    } catch (error) {
      console.error('google sign-in', error instanceof Error ? error.message : error)
    }
  }

  return NextResponse.redirect(
    env.siteUrl + (attempt?.link ? '/account?error=link' : `/login?error=oauth&next=${encodeURIComponent(next)}`),
  )
}
