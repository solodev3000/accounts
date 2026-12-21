import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { realEmail } from '@/lib/account'
import { loginPath } from '@/lib/paths'
import { Brand } from '@/app/ui/brand'
import { House } from '@/app/ui/marquee'
import { Avatar } from '@/app/ui/avatar'
import { AlertIcon } from '@/app/ui/icons'
import { AuthorizeForm } from './authorize-form'

type Search = Promise<Record<string, string | string[] | undefined>>

function one(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : ''
}

function Problem({ text }: { text: string }) {
  return (
    <main className="auth">
      <House />
      <div className="auth-inner">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="card auth-card">
          <header className="auth-head">
            <h1>Sign-in problem</h1>
          </header>
          <p className="notice error" role="alert" style={{ margin: 0 }}>
            <AlertIcon size={16} />
            {text}
          </p>
        </div>
      </div>
    </main>
  )
}

export default async function AuthorizePage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams
  const product = one(params.product)
  const redirectUri = one(params.redirect_uri)
  const codeChallenge = one(params.code_challenge)
  const state = one(params.state)

  if (!product || !redirectUri || !codeChallenge || redirectUri.length > 2000 || state.length > 500) {
    return <Problem text="This sign-in link is not complete. Go back to the app and try again." />
  }

  // Rebuilt from the four known parameters, so nothing else rides along.
  const here = `/authorize?${new URLSearchParams({
    product,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    state,
  })}`

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect(loginPath(here))

  const [{ data: productRow }, { data: profile }] = await Promise.all([
    supabase.from('products').select('name').eq('id', product).maybeSingle(),
    supabase.from('profiles').select('username, display_name').eq('id', user.id).maybeSingle(),
  ])

  if (!productRow) {
    return <Problem text="We do not know the app that sent you here." />
  }

  const email = realEmail(user.email)
  const name = profile?.display_name || profile?.username || email || 'Your account'
  const detail = profile?.username ? `@${profile.username}` : email !== name ? email : null

  return (
    <main className="auth">
      <House />
      <div className="auth-inner">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="card auth-card">
          <header className="auth-head">
            <h1>Continue to {productRow.name}</h1>
            <p className="muted">{productRow.name} will sign you in with this account.</p>
          </header>
          <div className="identity">
            <Avatar name={name} seed={user.id} />
            <div>
              <strong>{name}</strong>
              {detail && <span className="muted">{detail}</span>}
            </div>
          </div>
          <AuthorizeForm
            product={product}
            redirectUri={redirectUri}
            codeChallenge={codeChallenge}
            state={state}
            loginUrl={loginPath(here)}
          />
        </div>
      </div>
    </main>
  )
}
