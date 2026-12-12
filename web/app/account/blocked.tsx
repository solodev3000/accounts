'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { USERNAME_PATTERN } from '@/lib/account'
import { rpcMessage } from '@/lib/messages'
import { Avatar } from '@/app/ui/avatar'
import { Status, useRun } from './use-run'

export type BlockedPlayer = { id: string; username: string | null; display_name: string | null }

// Friends and people who sent a request have their own Block button; this is for anyone else,
// and for undoing a block.
export function Blocked({ players, userId }: { players: BlockedPlayer[]; userId: string }) {
  const supabase = createClient()
  const [username, setUsername] = useState('')
  const { busy, error, info, run } = useRun()

  function onBlock(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const name = username.trim()
      if (!USERNAME_PATTERN.test(name)) return 'No player has that username.'
      const { data: target, error: lookupError } = await supabase
        .from('profiles')
        .select('id')
        .eq('username', name)
        .maybeSingle()
      if (lookupError) return rpcMessage(lookupError)
      if (!target) return 'No player has that username.'
      if (target.id === userId) return 'You cannot block yourself.'

      const { error } = await supabase.rpc('block_user', { p_other: target.id })
      if (error) return rpcMessage(error)
      setUsername('')
    }, 'Blocked.')
  }

  function unblock(other: string) {
    run(async () => {
      const { error } = await supabase.rpc('unblock_user', { p_other: other })
      if (error) return rpcMessage(error)
    }, 'Unblocked.')
  }

  return (
    <>
      <form onSubmit={onBlock} className="inline-form">
        <label>
          Block a player by username
          <input
            name="block-username"
            placeholder="Username"
            autoComplete="off"
            maxLength={20}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <button type="submit" className="secondary" disabled={busy}>
          Block
        </button>
      </form>
      <Status error={error} info={info} />

      {players.length > 0 && (
        <ul className="list" style={{ marginTop: '1rem' }}>
          {players.map((player) => {
            const name = player.display_name || player.username || 'Player'
            return (
              <li key={player.id}>
                <div className="item">
                  <Avatar name={name} seed={player.id} />
                  <div className="item-text">
                    <span>{name}</span>
                    {player.username && <span className="muted">@{player.username}</span>}
                  </div>
                </div>
                <button type="button" className="secondary small" disabled={busy} onClick={() => unblock(player.id)}>
                  Unblock
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
