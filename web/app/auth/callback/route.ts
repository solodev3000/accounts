import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import { safeNext } from '@/lib/paths'

// Where Discord (and Apple, if added) send the browser back to, for both sign-in
// and linking. Swaps the PKCE code for a session cookie, then goes to `next`.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const next = safeNext(params.get('next'))
  const code = params.get('code')

  const supabase = await createClient()

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      // Redirect to the configured site origin, not the request's Host header.
      return NextResponse.redirect(env.siteUrl + next)
    }
  }

  // Failed. If a session already exists this was a link attempt from /account.
  const { data } = await supabase.auth.getClaims()
  const target = data?.claims
    ? '/account?error=link'
    : `/login?error=oauth&next=${encodeURIComponent(next)}`
  return NextResponse.redirect(env.siteUrl + target)
}
