import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { USERNAME_PATTERN } from '@/lib/account'
import { loginPath } from '@/lib/paths'
import { canOpen, previewAs, previewPosts, previewViewer } from '@/lib/preview'
import { shownName, type Badge, type Post, type ReportKind, type Viewer, type Visibility } from '@/lib/profile'
import { Brand } from '@/app/ui/brand'
import { Avatar } from '@/app/ui/avatar'
import { LegalLinks } from '@/app/ui/legal-links'
import { GamepadIcon } from '@/app/ui/icons'
import { FriendButton } from './friend-button'
import { ReportButton } from './report'
import { Posts } from './posts'
import { ViewAs } from './view-as'
import { InLists } from './in-lists'

// A player's page. Who may see it (only them, their friends, or anyone with the link) and what it
// shows are decided by public_profile() and profile_posts() in the database, not here. Its owner can
// also look at it as someone else does (?as=friend, see lib/preview.ts); for anyone else that does nothing.

type Game = { id: string; name: string }
type Rank = { leaderboard: string; name: string; product: string; score: number; rank: number }
type PublicProfile = {
  id: string
  username: string
  display_name: string | null
  avatar_url: string | null
  bio: string
  visibility: Visibility
  member_since: string
  online: boolean
  current_product: Game | null
  games: Game[]
  ranks: Rank[]
  badges: Badge[]
  viewer: Viewer | null
}

// Players choose who has the link; search engines are not sent to these pages.
export const metadata: Metadata = {
  title: 'Player · Monteworks',
  robots: { index: false, follow: false },
}

const number = new Intl.NumberFormat('en-US')
const joined = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export default async function PublicProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>
  searchParams: Promise<{ as?: string | string[] }>
}) {
  const { username } = await params
  if (!USERNAME_PATTERN.test(username)) notFound()

  const supabase = await createClient()
  const [{ data, error }, posts, auth] = await Promise.all([
    supabase.rpc('public_profile', { p_username: username }),
    supabase.rpc('profile_posts', { p_username: username }),
    supabase.auth.getUser(),
  ])
  if (error) throw new Error('Could not load the profile.')
  // Private, friends only, blocked, a guest, or no such player: all the same from outside.
  if (!data) notFound()

  const profile = data as PublicProfile
  const signedIn = Boolean(auth.data.user)
  const ownsPage = profile.viewer?.relation === 'self'
  const as = ownsPage ? previewAs((await searchParams).as) : null
  // From here on the page is drawn for this viewer: the caller, or whoever its owner is previewing.
  const viewer = as ? previewViewer(as) : profile.viewer
  const viewerId = as ? null : (auth.data.user?.id ?? null)
  const isOwner = viewer?.relation === 'self'
  // The person being previewed can't open the page. How the owner looks in lists has nothing to do with it.
  const shut = as !== null && as !== 'lists' && !canOpen(profile.visibility, as)
  const loaded = (posts.data ?? []) as Post[]
  const shownPosts = as && as !== 'lists' ? await previewPosts(supabase, loaded, profile.id) : loaded
  const name = shownName(profile.display_name, profile.username)
  const status = profile.online
    ? profile.current_product
      ? `In ${profile.current_product.name}`
      : 'Online'
    : 'Offline'
  // Pictures are premade, so there's no picture to report.
  const reportable: ReportKind[] = [...(profile.bio ? (['bio'] as const) : []), 'name']

  return (
    <main className="account">
      <header className="topbar">
        <Brand label="Player" />
        {signedIn ? <a href="/account">Your account</a> : <a href={loginPath(`/u/${profile.username}`)}>Sign in</a>}
      </header>

      {ownsPage && <ViewAs username={profile.username} as={as} shut={shut} />}

      {isOwner && profile.visibility !== 'link' && (
        <p className="notice ok" style={{ marginTop: 0 }}>
          {profile.visibility === 'private'
            ? 'Only you can see this page.'
            : 'Only you and your friends can see this page.'}{' '}
          <a href="/account">Change who can see it</a>
        </p>
      )}

      {as === 'lists' ? (
        <InLists player={profile} status={status} ranks={profile.ranks} />
      ) : shut ? (
        <section className="card">
          <header className="card-head">
            <h2>They can&rsquo;t open your page</h2>
          </header>
          <p className="muted">
            They get a &ldquo;page not found&rdquo; message, the same as for a player who doesn&rsquo;t exist.{' '}
            {profile.visibility === 'friends' ? 'Only your friends can open it.' : 'Only you can open it.'}
          </p>
          <a className="button-link" href="/account">
            Change who can see it
          </a>
        </section>
      ) : (
        <>
          <section className="hero profile-hero">
            <Avatar name={name} seed={profile.id} url={profile.avatar_url} large online={profile.online} />
            <div className="hero-text">
              <h1>{name}</h1>
              <p className="muted">
                @{profile.username} · {status} · Joined {joined.format(new Date(profile.member_since))}
              </p>
              {profile.bio && <p className="bio">{profile.bio}</p>}
            </div>
            <div className="hero-actions" inert={as !== null}>
              {isOwner && (
                <a className="button-link" href="/account">
                  Edit your page
                </a>
              )}
              {viewer && !isOwner && <FriendButton owner={profile.id} relation={viewer.relation} />}
              {!viewer && <a href={loginPath(`/u/${profile.username}`)}>Sign in to add friend</a>}
              {viewer?.can_report && <ReportButton target={profile.id} kinds={reportable} />}
            </div>
          </section>

          {profile.badges.length > 0 && (
            <section className="card">
              <header className="card-head">
                <h2>Badges</h2>
                <p className="muted">Unlocked by playing across Monteworks games.</p>
              </header>
              <ul className="badges">
                {profile.badges.map((badge) => (
                  <li key={badge.id} title={`Unlocked ${badge.unlocked_at.slice(0, 10)}`}>
                    <strong>{badge.name}</strong>
                    {badge.game && <span className="muted">{badge.game}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card">
            <header className="card-head">
              <h2>Posts</h2>
              {viewer && !isOwner && !viewer.can_comment && viewer.relation !== 'friends' && (
                <p className="muted">Friends of {name} can comment.</p>
              )}
            </header>
            {posts.error ? (
              <p className="notice error" style={{ margin: 0 }}>
                Could not load the posts.
              </p>
            ) : (
              <Posts
                owner={{ id: profile.id, username: profile.username, name, avatarUrl: profile.avatar_url }}
                viewerId={viewerId}
                viewer={viewer}
                posts={shownPosts}
                preview={as !== null}
              />
            )}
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
        </>
      )}

      <p className="auth-foot">
        <LegalLinks />
      </p>
    </main>
  )
}
