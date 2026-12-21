'use client'

import { createClient } from '@/lib/supabase/client'
import { VISIBILITY, type Visibility } from '@/lib/profile'
import { Status, useRun } from './use-run'

type Props = { userId: string; username: string; visibility: Visibility }

// Who can open the player's page (/u/<username>): only them, their friends, or anyone with the
// link. Only them until they choose otherwise.
export function PublicProfile({ userId, username, visibility }: Props) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function set(value: Visibility) {
    if (value === visibility) return
    run(async () => {
      const { error } = await supabase.from('profiles').update({ visibility: value }).eq('id', userId)
      if (error) return 'Could not change that. Try again.'
    }, 'Saved.')
  }

  if (!username) return <p className="empty">Pick a username above first. It becomes your page&rsquo;s address.</p>

  const path = `/u/${username}`
  const chosen = VISIBILITY.find((v) => v.id === visibility) ?? VISIBILITY[0]
  return (
    <>
      <div className="segmented three" role="group" aria-label="Who can see your page">
        {VISIBILITY.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={option.id === visibility}
            disabled={busy}
            onClick={() => set(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {chosen.text} Your page shows your picture, bio, badges, posts, the games you play with your rank and numbers
        in them, your leaderboard places, and whether you&rsquo;re online. You can leave most of that off under
        Design your page. Your email, wallet and friends list are never shown.
      </p>
      <div className="row">
        <a className="button-link" href={path}>
          {visibility === 'private' ? 'Preview your page' : 'Open your page'}
        </a>
        <a className="button-link" href={`${path}?design=1`}>
          Design your page
        </a>
        {visibility !== 'private' && <span className="muted small-text">accounts.monteworks.com{path}</span>}
      </div>
      <Status error={error} info={info} />
    </>
  )
}
