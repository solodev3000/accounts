import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { loginPath } from '@/lib/paths'
import { Brand } from '@/app/ui/brand'
import { LegalLinks } from '@/app/ui/legal-links'
import { ARCADE_SITE } from '@/lib/arcade'
import { MakerGames } from './maker'

// Where anyone with an account sends a game to the Monteworks Arcade, and sees how the ones they sent are doing.
// The database decides everything (20261214000600_arcade_uploads.sql); a game is public only after review.

export const metadata: Metadata = {
  title: 'Your games · Monteworks',
  robots: { index: false, follow: false },
}

export default async function GamesPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect(loginPath('/games'))

  return (
    <main className="account">
      <header className="topbar">
        <Brand label="Your games" />
        <span className="row">
          <a href={ARCADE_SITE}>The Arcade</a>
          <a href="/account">Your account</a>
        </span>
      </header>
      <section className="card">
        <header className="card-head">
          <h2>Your games on the Arcade</h2>
          <p className="muted">
            Upload a game that runs in a browser. We play it first, and once it’s approved it goes live on
            arcade.monteworks.com with your name on it.
          </p>
        </header>
        {user.is_anonymous ? (
          <p className="empty">
            You’re playing as a guest. <a href="/account#security">Add an email to your account</a> to upload games.
          </p>
        ) : (
          <MakerGames userId={user.id} />
        )}
      </section>
      <p className="auth-foot">
        <LegalLinks />
      </p>
    </main>
  )
}
