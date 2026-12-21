'use client'

import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  gamesShown,
  lightOf,
  readDesign,
  sceneOf,
  type GameCard,
  type Part,
  type SavedDesign,
  type Style,
} from '@/lib/design'
import type { PreviewAs } from '@/lib/preview'
import { shownName, type Badge, type Post, type ReportKind, type Viewer, type Visibility } from '@/lib/profile'
import { loginPath } from '@/lib/paths'
import { Backdrop, Marquee } from '@/app/ui/marquee'
import { FriendButton } from './friend-button'
import { ReportButton } from './report'
import { Posts } from './posts'
import { Boards, Games, Pins, Spotlight, type Rank } from './parts'
import { Designer } from './designer'
import { ViewAs } from './view-as'

export type PageProfile = {
  id: string
  username: string
  display_name: string | null
  avatar_url: string | null
  bio: string
  visibility: Visibility
  design: SavedDesign
  member_since: string
  online: boolean
  current_product: { id: string; name: string } | null
  // the game that leads the page, and (for its owner only) the one that would by itself
  spotlight: string | null
  auto_spotlight: string | null
  games: GameCard[]
  ranks: Rank[]
  badges: Badge[]
  pinned: Post | null
  viewer: Viewer | null
}

type Props = {
  profile: PageProfile
  posts: Post[]
  postsFailed: boolean
  // Who the page is drawn for: the caller, or whoever its owner is previewing (see lib/preview.ts).
  viewer: Viewer | null
  viewerId: string | null
  as: PreviewAs | null
  shut: boolean
  owns: boolean
  // "December 2026"
  joined: string
  // The designer's choices, for the owner.
  styles: Style[]
  designing: boolean
  topbar: ReactNode
  foot: ReactNode
  // Drawn in place of the page (a closed door, or how the owner looks in lists).
  instead: ReactNode
}

// A player's page: their name in lights, the game in the spotlight, and what they chose to show.
export function Player({
  profile, posts, postsFailed, viewer, viewerId, as, shut, owns, joined, styles, designing, topbar, foot, instead,
}: Props) {
  const [draft, setDraft] = useState<SavedDesign | null>(null)
  const [open, setOpen] = useState(designing)
  const design = readDesign(draft ?? profile.design)
  const isOwner = viewer?.relation === 'self'

  // The database decides this for everyone else; while the owner tries things out, it's worked out here.
  const played = (id: string | null) => profile.games.find((game) => game.id === id) ?? null
  const leadId = !draft
    ? profile.spotlight
    : design.spotlight === 'none'
      ? null
      : (played(design.spotlight === 'auto' ? profile.auto_spotlight : design.spotlight)?.id ?? null)
  const games = gamesShown(profile.games, design, leadId)
  const lead = games.find((game) => game.id === leadId) ?? null
  const others = games.filter((game) => game.id !== leadId)
  const light = lightOf(design, lead)

  const name = shownName(profile.display_name, profile.username)
  const status = profile.online
    ? profile.current_product
      ? `In ${profile.current_product.name}`
      : 'Online'
    : 'Offline'
  // Pictures are premade, so there's no picture to report.
  const reportable: ReportKind[] = [...(profile.bio ? (['bio'] as const) : []), 'name']

  const parts: Partial<Record<Part, ReactNode>> = {
    spotlight: lead && <Spotlight game={lead} playing={profile.online && profile.current_product?.id === lead.id} />,
    posts: (
      <section className="part">
        <header className="card-head part-head">
          <h2>Posts</h2>
          {viewer && !isOwner && !viewer.can_comment && viewer.relation !== 'friends' && (
            <p className="muted">Friends of {name} can comment.</p>
          )}
        </header>
        {postsFailed ? (
          <p className="notice error" style={{ margin: 0 }}>
            Could not load the posts.
          </p>
        ) : (
          <Posts
            owner={{ id: profile.id, username: profile.username, name, avatarUrl: profile.avatar_url }}
            viewerId={viewerId}
            viewer={viewer}
            posts={posts}
            pinned={profile.pinned}
            preview={as !== null}
          />
        )}
      </section>
    ),
    games: others.length > 0 && <Games games={others} />,
    pins: design.pins && profile.badges.length > 0 && <Pins badges={profile.badges} />,
    boards: design.boards && profile.ranks.length > 0 && <Boards ranks={profile.ranks} />,
  }
  // The spotlight runs the width of the page, above or below the posts; the small parts sit beside them.
  const order = design.order
  // On a phone it's all one column, in exactly the player's order.
  const at = (part: Part) => ({ 'data-part': part, style: { '--at': order.indexOf(part) } as CSSProperties })
  const side = order.filter((part) => part !== 'spotlight' && part !== 'posts' && parts[part])
  const spotlight = parts.spotlight && (
    <div key="spotlight" {...at('spotlight')}>
      {parts.spotlight}
    </div>
  )

  const editing = owns && open && as === null
  return (
    <main
      className={`player panel-${design.panel} text-${design.text}${editing ? ' designing' : ''}`}
      style={{ '--light': light } as CSSProperties}
    >
      <div className="player-house">
        <Backdrop scene={sceneOf(design, lead)} dim={design.dim} light={light} />
      </div>
      {topbar}

      {owns && !editing && (
        <ViewAs username={profile.username} as={as} shut={shut} onDesign={as === null ? () => setOpen(true) : undefined} />
      )}

      {instead ?? (
        <>
          {isOwner && !editing && profile.visibility !== 'link' && (
            <p className="notice ok" style={{ marginTop: 0 }}>
              <span>
                {profile.visibility === 'private'
                  ? 'Only you can see this page.'
                  : 'Only you and your friends can see this page.'}{' '}
                <a href="/account">Change who can see it</a>
              </span>
            </p>
          )}

          <div className="player-sign">
            <Marquee
              name={name}
              seed={profile.id}
              url={profile.avatar_url}
              online={profile.online}
              design={design}
              light={light}
              line={
                <>
                  <span>@{profile.username}</span>
                  {lead?.career && <b>{lead.career.name}</b>}
                  <span>{status}</span>
                  <span>Since {joined}</span>
                </>
              }
            />
          </div>

          <div className={design.centred ? 'player-under centred' : 'player-under'}>
            {profile.bio && <p className="bio">{profile.bio}</p>}
            <div className="hero-actions" inert={as !== null}>
              {viewer && !isOwner && <FriendButton owner={profile.id} relation={viewer.relation} />}
              {!viewer && <a href={loginPath(`/u/${profile.username}`)}>Sign in to add friend</a>}
              {viewer?.can_report && <ReportButton target={profile.id} kinds={reportable} />}
            </div>
          </div>

          {isOwner && profile.games.length === 0 && (
            <p className="empty">Play a Monteworks game signed in, and it takes the spotlight here.</p>
          )}

          <div className="player-parts">
            {order.indexOf('spotlight') < order.indexOf('posts') && spotlight}
            <div className={side.length ? 'player-columns' : 'player-columns single'}>
              <div {...at('posts')}>{parts.posts}</div>
              {side.length > 0 && (
                <div className="player-side">
                  {side.map((part) => (
                    <div key={part} {...at(part)}>
                      {parts[part]}
                    </div>
                  ))}
                </div>
              )}
            </div>
            {order.indexOf('spotlight') > order.indexOf('posts') && spotlight}
          </div>
        </>
      )}

      {foot}

      {editing && (
        <Designer
          name={name}
          saved={profile.design}
          design={design}
          styles={styles}
          games={profile.games}
          light={light}
          onChange={setDraft}
          onClose={() => {
            setDraft(null)
            setOpen(false)
          }}
        />
      )}
    </main>
  )
}
