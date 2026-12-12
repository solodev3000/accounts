import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { USERNAME_PATTERN } from '@/lib/account'
import { Brand } from '@/app/ui/brand'
import { Avatar } from '@/app/ui/avatar'
import { LegalLinks } from '@/app/ui/legal-links'
import { GamepadIcon } from '@/app/ui/icons'

// A player's public page. It exists only while they have switched it on in their account;
// what it may show is decided by public_profile() in the database, not here.

type Game = { id: string; name: string }
type Rank = { leaderboard: string; name: string; product: string; score: number; rank: number }
type PublicProfile = {
  id: string
  username: string
  display_name: string | null
  member_since: string
  online: boolean
  current_product: Game | null
  games: Game[]
  ranks: Rank[]
}

// Players choose to share the link; search engines are not sent to these pages.
export const metadata: Metadata = {
  title: 'Player · Monteworks',
  robots: { index: false, follow: false },
}

const number = new Intl.NumberFormat('en-US')
const joined = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export default async function PublicProfilePage({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params
  if (!USERNAME_PATTERN.test(username)) notFound()

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('public_profile', { p_username: username })
  if (error) throw new Error('Could not load the profile.')
  // Private, a guest, or no such player: all the same from outside.
  if (!data) notFound()

  const profile = data as PublicProfile
  const name = profile.display_name || profile.username
  const status = profile.online
    ? profile.current_product
      ? `In ${profile.current_product.name}`
      : 'Online'
    : 'Offline'

  return (
    <main className="account">
      <header className="topbar">
        <Brand label="Player" />
        <a href="/account">Your account</a>
      </header>

      <section className="hero">
        <Avatar name={name} seed={profile.id} large online={profile.online} />
        <div className="hero-text">
          <h1>{name}</h1>
          <p className="muted">
            @{profile.username} · {status} · Joined {joined.format(new Date(profile.member_since))}
          </p>
        </div>
      </section>

      <section className="card">
        <header className="card-head">
          <h2>Games</h2>
        </header>
        {profile.games.length === 0 ? (
          <p className="empty">No games played yet.</p>
        ) : (
          <ul className="list">
            {profile.games.map((game) => (
              <li key={game.id}>
                <div className="item">
                  <span className="item-icon">
                    <GamepadIcon />
                  </span>
                  <div className="item-text">
                    <span>{game.name}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <header className="card-head">
          <h2>Leaderboards</h2>
        </header>
        {profile.ranks.length === 0 ? (
          <p className="empty">No scores yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Game</th>
                  <th>Leaderboard</th>
                  <th className="num">Place</th>
                  <th className="num">Best score</th>
                </tr>
              </thead>
              <tbody>
                {profile.ranks.map((rank) => (
                  <tr key={rank.leaderboard}>
                    <td>{rank.product}</td>
                    <td>{rank.name}</td>
                    <td className="num">#{number.format(rank.rank)}</td>
                    <td className="num">{number.format(rank.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="auth-foot">
        <LegalLinks />
      </p>
    </main>
  )
}
