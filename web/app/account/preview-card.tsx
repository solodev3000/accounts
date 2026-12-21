'use client'

import { createContext, useContext, useState, type ReactNode } from 'react'
import { Backdrop, Marquee } from '@/app/ui/marquee'
import type { Design } from '@/lib/design'
import { previewPath } from '@/lib/preview'
import { shownName, type Badge, type Visibility } from '@/lib/profile'

// What the player has typed into the forms but maybe not saved yet.
type Draft = { username?: string; displayName?: string; bio?: string }
type Drafts = { draft: Draft; edit: (change: Draft) => void }

const DraftContext = createContext<Drafts>({ draft: {}, edit: () => {} })

// Wraps the profile forms and the card beside them, so the card follows the typing.
export function ProfileDraft({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<Draft>({})
  const edit = (change: Draft) => setDraft((before) => ({ ...before, ...change }))
  return <DraftContext.Provider value={{ draft, edit }}>{children}</DraftContext.Provider>
}

export function useProfileDraft(): Drafts {
  return useContext(DraftContext)
}

const WHO: Record<Visibility, string> = {
  private: 'Only you can open your page. Your name and picture still show in lists.',
  friends: 'Your friends can open your page.',
  link: 'Anyone with the link can open your page.',
}

type Props = {
  userId: string
  // as saved
  username: string
  displayName: string
  bio: string
  avatarUrl: string | null
  badges: Badge[]
  visibility: Visibility
  // the look of their page, and their rank in the game that leads it
  design: Design
  light: string
  scene: string
  rank: string | null
  // "December 2026"
  joined: string | null
}

// The top of the player's page as others see it, updated while they type.
export function PreviewCard({
  userId, username, displayName, bio, avatarUrl, badges, visibility, design, light, scene, rank, joined,
}: Props) {
  const { draft } = useProfileDraft()
  const shown = {
    username: (draft.username ?? username).trim(),
    displayName: (draft.displayName ?? displayName).trim(),
    bio: (draft.bio ?? bio).trim(),
  }
  const unsaved = shown.username !== username || shown.displayName !== displayName || shown.bio !== bio.trim()
  const name = shownName(shown.displayName, shown.username)
  const onPage = badges.filter((badge) => !badge.hidden)

  return (
    <aside className="card preview-card" aria-label="How others see you">
      <header className="row spread">
        <h2>How others see you</h2>
        {unsaved && <span className="badge neutral">Not saved yet</span>}
      </header>
      <div className="mini-stage">
        <Backdrop scene={scene} dim={design.dim} light={light} />
        <Marquee
          name={name}
          seed={userId}
          url={avatarUrl}
          design={design}
          light={light}
          mini
          line={
            <>
              {shown.username && <span>@{shown.username}</span>}
              {rank && <b>{rank}</b>}
              {joined && <span>Since {joined}</span>}
            </>
          }
        />
      </div>
      {shown.bio && <p className="preview-bio">{shown.bio}</p>}
      {design.pins && onPage.length > 0 && (
        <p className="muted small-text">Wearing {onPage.map((badge) => badge.name).join(', ')}.</p>
      )}
      {username ? (
        <>
          <p className="muted small-text">{WHO[visibility]}</p>
          <div className="row">
            <a className="button-link" href={`/u/${username}?design=1`}>
              Design your page
            </a>
            <a href={previewPath(username, 'friend')}>See the full page</a>
          </div>
        </>
      ) : (
        <p className="muted small-text">Save a username to get your own page.</p>
      )}
    </aside>
  )
}
