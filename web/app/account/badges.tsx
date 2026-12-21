'use client'

import { createClient } from '@/lib/supabase/client'
import { profileProblem, type Badge } from '@/lib/profile'
import { Pin } from '@/app/u/[username]/parts'
import { Status, useRun } from './use-run'

// The items the player got from unlocks, each shown on their page unless they hide it.
export function Badges({ badges }: { badges: Badge[] }) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function toggle(badge: Badge) {
    run(async () => {
      const { error } = await supabase.rpc('profile_hide_badge', { p_sku: badge.id, p_hidden: !badge.hidden })
      if (error) return profileProblem(error)
    })
  }

  return (
    <>
      <ul className="list">
        {badges.map((badge) => (
          <li key={badge.id}>
            <div className="item pin-small">
              <Pin badge={badge} />
              <div className="item-text">
                <span>{badge.name}</span>
                <span className="muted">
                  {badge.game ? `${badge.game} · ` : ''}Unlocked {badge.unlocked_at.slice(0, 10)}
                </span>
              </div>
            </div>
            <span className="row">
              <span className={badge.hidden ? 'badge neutral' : 'badge'}>{badge.hidden ? 'Hidden' : 'Shown'}</span>
              <button type="button" className="secondary small" disabled={busy} onClick={() => toggle(badge)}>
                {badge.hidden ? 'Show' : 'Hide'}
              </button>
            </span>
          </li>
        ))}
      </ul>
      <Status error={error} info={info} />
    </>
  )
}
