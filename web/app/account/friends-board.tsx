'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Avatar } from '@/app/ui/avatar'

export type Board = { id: string; name: string; product_id: string }

type Entry = {
  rank: number
  user_id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  score: number
  has_page: boolean
}

type Props = { boards: Board[]; productNames: Record<string, string>; userId: string }

const number = new Intl.NumberFormat('en-US')

// One game's leaderboard, cut down to the player and their friends.
export function FriendsBoard({ boards, productNames, userId }: Props) {
  const supabase = createClient()
  const [board, setBoard] = useState(boards[0]?.id ?? '')
  // Empty while loading; a failed read leaves a message instead.
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!board) return
    let stopped = false
    setEntries(null)
    setFailed(false)
    supabase
      .rpc('leaderboard_top', { p_leaderboard: board, p_limit: 50, p_friends_only: true })
      .then(({ data, error }) => {
        if (stopped) return
        if (error) setFailed(true)
        else setEntries((data ?? []) as Entry[])
      })
    return () => {
      stopped = true
    }
    // supabase is the same for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board])

  if (boards.length === 0) return <p className="empty">No game has a leaderboard yet.</p>

  return (
    <>
      <label>
        Leaderboard
        <select value={board} onChange={(e) => setBoard(e.target.value)}>
          {boards.map((b) => (
            <option key={b.id} value={b.id}>
              {productNames[b.product_id] ?? b.product_id}: {b.name}
            </option>
          ))}
        </select>
      </label>

      {failed ? (
        <p className="notice error" role="alert">
          Could not load that leaderboard.
        </p>
      ) : entries === null ? (
        <p className="empty" style={{ marginTop: '1rem' }}>
          Loading…
        </p>
      ) : entries.length === 0 ? (
        <p className="empty" style={{ marginTop: '1rem' }}>
          No scores from you or your friends yet.
        </p>
      ) : (
        <ul className="list" style={{ marginTop: '1rem' }}>
          {entries.map((entry) => {
            const name = entry.display_name || entry.username || 'Player'
            return (
              <li key={entry.user_id}>
                <div className="item">
                  <span className="rank">{entry.rank}</span>
                  <Avatar name={name} seed={entry.user_id} url={entry.avatar_url} />
                  <div className="item-text">
                    <span>
                      {entry.has_page && entry.username ? (
                        <a className="name-link" href={`/u/${entry.username}`}>
                          {name}
                        </a>
                      ) : (
                        name
                      )}
                      {entry.user_id === userId ? ' (you)' : ''}
                    </span>
                    {entry.username && <span className="muted">@{entry.username}</span>}
                  </div>
                </div>
                <strong>{number.format(entry.score)}</strong>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
