'use client'

import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from './use-run'

type Props = { userId: string; username: string; isPublic: boolean }

// The switch for the player's public page (/u/<username>). Off until they turn it on.
export function PublicProfile({ userId, username, isPublic }: Props) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function set(value: boolean) {
    run(
      async () => {
        const { error } = await supabase.from('profiles').update({ is_public: value }).eq('id', userId)
        if (error) return 'Could not change that. Try again.'
      },
      value ? 'Your profile is public.' : 'Your profile is private.',
    )
  }

  if (!username) return <p className="empty">Pick a username above first. It becomes your page&rsquo;s address.</p>

  const path = `/u/${username}`
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        A public profile shows anyone with the link your names, when you joined, the games you play, your leaderboard
        places, and whether you&rsquo;re online and in which game. Your email, wallet and friends are never shown.
      </p>
      {isPublic ? (
        <div className="row">
          <span>
            Your page:{' '}
            <a href={path} target="_blank" rel="noopener">
              {path}
            </a>
          </span>
          <button type="button" className="secondary small" disabled={busy} onClick={() => set(false)}>
            Make it private
          </button>
        </div>
      ) : (
        <button type="button" disabled={busy} onClick={() => set(true)}>
          Make my profile public
        </button>
      )}
      <Status error={error} info={info} />
    </>
  )
}
