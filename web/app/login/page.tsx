import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { safeNext } from '@/lib/paths'
import { Brand } from '@/app/ui/brand'
import { House } from '@/app/ui/marquee'
import { LegalLinks } from '@/app/ui/legal-links'
import { LoginForm } from './login-form'

type Search = Promise<{ next?: string | string[]; error?: string | string[]; deleted?: string | string[] }>

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams
  const next = safeNext(params.next)

  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  if (data?.claims) redirect(next)

  return (
    <main className="auth">
      <House />
      <div className="auth-inner">
        <div className="auth-brand">
          <Brand />
        </div>
        <LoginForm next={next} failed={typeof params.error === 'string'} deleted={params.deleted === '1'} />
        <p className="auth-foot">
          One account for all Monteworks games and sites. By continuing you agree to the terms and privacy policy, and
          confirm you are 13 or older.
        </p>
        <p className="auth-foot">
          <LegalLinks />
        </p>
      </div>
    </main>
  )
}
