'use client'

import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import { profileProblem, type Relation } from '@/lib/profile'

// Add friend, answer a request, or cancel one, from the player's page.
export function FriendButton({ owner, relation }: { owner: string; relation: Relation }) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function call(fn: string, args: Record<string, unknown>, done: string) {
    run(async () => {
      const { error } = await supabase.rpc(fn, args)
      if (error) return profileProblem(error)
    }, done)
  }

  return (
    <div className="stack-small">
      <div className="row">
        {relation === 'none' && (
          <button type="button" className="small" disabled={busy} onClick={() => call('friend_request', { p_target: owner }, 'Request sent.')}>
            Add friend
          </button>
        )}
        {relation === 'outgoing' && (
          <>
            <span className="badge neutral">Request sent</span>
            <button type="button" className="secondary small" disabled={busy} onClick={() => call('friend_remove', { p_other: owner }, '')}>
              Cancel
            </button>
          </>
        )}
        {relation === 'incoming' && (
          <>
            <button
              type="button"
              className="small"
              disabled={busy}
              onClick={() => call('friend_respond', { p_other: owner, p_accept: true }, 'You’re friends now.')}
            >
              Accept friend request
            </button>
            <button
              type="button"
              className="secondary small"
              disabled={busy}
              onClick={() => call('friend_respond', { p_other: owner, p_accept: false }, '')}
            >
              Decline
            </button>
          </>
        )}
        {relation === 'friends' && <span className="badge">Friends</span>}
      </div>
      <Status error={error} info={info} />
    </div>
  )
}
