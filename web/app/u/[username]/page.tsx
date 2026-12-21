import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { USERNAME_PATTERN } from '@/lib/account'
import { loginPath } from '@/lib/paths'
import type { Style } from '@/lib/design'
import { canOpen, previewAs, previewPosts, previewViewer } from '@/lib/preview'
import type { Post } from '@/lib/profile'
import { Brand } from '@/app/ui/brand'
import { LegalLinks } from '@/app/ui/legal-links'
import { InLists } from './in-lists'
import { Player, type PageProfile } from './player'

// A player's page. Who may see it (only them, their friends, or anyone with the link) and what it
// shows are decided by public_profile() and profile_posts() in the database, not here. Its owner can
// design it (?design=1 opens the designer) and look at it as someone else does (?as=friend, see
// lib/preview.ts); for anyone else those do nothing.

// Players choose who has the link; search engines are not sent to these pages.
export const metadata: Metadata = {
  title: 'Player · Monteworks',
  robots: { index: false, follow: false },
}

const joined = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export default async function PublicProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>
  searchParams: Promise<{ as?: string | string[]; design?: string | string[] }>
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

  const profile = data as PageProfile
  const signedIn = Boolean(auth.data.user)
  const owns = profile.viewer?.relation === 'self'
  const search = await searchParams
  const as = owns ? previewAs(search.as) : null
  // From here on the page is drawn for this viewer: the caller, or whoever its owner is previewing.
  const viewer = as ? previewViewer(as) : profile.viewer
  const viewerId = as ? null : (auth.data.user?.id ?? null)
  // The person being previewed can't open the page. How the owner looks in lists has nothing to do with it.
  const shut = as !== null && as !== 'lists' && !canOpen(profile.visibility, as)

  let shownPosts = (posts.data ?? []) as Post[]
  if (as && as !== 'lists') {
    const all = await previewPosts(supabase, profile.pinned ? [profile.pinned, ...shownPosts] : shownPosts, profile.id)
    if (profile.pinned) profile.pinned = all.shift() ?? null
    shownPosts = all
  }

  const styles = owns && !as ? await supabase.from('profile_styles').select('kind, id, name').eq('active', true).order('sort') : null

  const instead =
    as === 'lists' ? (
      <InLists
        player={profile}
        status={
          profile.online ? (profile.current_product ? `In ${profile.current_product.name}` : 'Online') : 'Offline'
        }
        ranks={profile.ranks}
      />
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
    ) : null

  return (
    <Player
      profile={profile}
      posts={shownPosts}
      postsFailed={Boolean(posts.error)}
      viewer={viewer}
      viewerId={viewerId}
      as={as}
      shut={shut}
      owns={owns}
      joined={joined.format(new Date(profile.member_since))}
      styles={(styles?.data ?? []) as Style[]}
      designing={search.design === '1'}
      instead={instead}
      topbar={
        <header className="topbar">
          <Brand label="Player" />
          {signedIn ? <a href="/account">Your account</a> : <a href={loginPath(`/u/${profile.username}`)}>Sign in</a>}
        </header>
      }
      foot={
        <p className="auth-foot">
          <LegalLinks />
        </p>
      }
    />
  )
}
