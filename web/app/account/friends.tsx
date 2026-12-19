'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { USERNAME_PATTERN } from '@/lib/account'
import { rpcMessage } from '@/lib/messages'
import { Avatar } from '@/app/ui/avatar'
import { Status, useRun } from './use-run'

export type Friend = {
  user_id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  status: 'accepted' | 'incoming' | 'outgoing'
  online: boolean | null
  current_product: string | null
  last_seen_at: string | null
  has_page: boolean
}

type Props = { friends: Friend[]; productNames: Record<string, string> }

function label(friend: Friend): string {
  return friend.display_name || friend.username || 'Player'
}

// How often the list re-reads itself while the page is in view.
const REFRESH_MS = 30_000

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

// "Last seen 3 hours ago". Without a time to compare against (before the page has loaded in the
// browser) or a last report, it is just "Offline".
function lastSeen(at: string | null, now: number | null): string {
  if (!at || now === null) return 'Offline'
  const minutes = Math.floor((now - new Date(at).getTime()) / 60_000)
  if (minutes < 1) return 'Last seen just now'
  if (minutes < 60) return `Last seen ${relative.format(-minutes, 'minute')}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Last seen ${relative.format(-hours, 'hour')}`
  const days = Math.floor(hours / 24)
  if (days < 30) return `Last seen ${relative.format(-days, 'day')}`
  if (days < 365) return `Last seen ${relative.format(-Math.floor(days / 30), 'month')}`
  return 'Last seen over a year ago'
}

export function Person({ friend, detail, online }: { friend: Friend; detail: string; online?: boolean }) {
  return (
    <div className="item">
      <Avatar name={label(friend)} seed={friend.user_id} url={friend.avatar_url} online={online} />
      <div className="item-text">
        <span>
          {friend.has_page && friend.username ? (
            <a className="name-link" href={`/u/${friend.username}`}>
              {label(friend)}
            </a>
          ) : (
            label(friend)
          )}
        </span>
        <span className="muted">{detail}</span>
      </div>
    </div>
  )
}

export function Friends({ friends: loaded, productNames }: Props) {
  const supabase = createClient()
  const router = useRouter()
  const [username, setUsername] = useState('')
  const { busy, error, info, run } = useRun()
  const [friends, setFriends] = useState(loaded)
  // The browser's clock, for "last seen". Empty until the page has loaded there.
  const [now, setNow] = useState<number | null>(null)

  // A fresh copy from the server (after any change on this page) replaces the list.
  useEffect(() => {
    setFriends(loaded)
    setNow(Date.now())
  }, [loaded])

  // Re-reads the list every 30 seconds while the page is in view, and when the player comes back to it.
  useEffect(() => {
    let stopped = false
    const incomingBefore = loaded.filter((f) => f.status === 'incoming').length

    async function read() {
      if (document.visibilityState !== 'visible') return
      const { data, error } = await supabase.rpc('friends_list')
      if (stopped || error || !data) return
      const rows = data as Friend[]
      setFriends(rows)
      setNow(Date.now())
      // The request count on the tab comes from the page, so a new or answered request reloads it.
      if (rows.filter((f) => f.status === 'incoming').length !== incomingBefore) router.refresh()
    }

    const timer = setInterval(read, REFRESH_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      stopped = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
    // supabase and router are the same for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  const incoming = friends.filter((f) => f.status === 'incoming')
  const outgoing = friends.filter((f) => f.status === 'outgoing')
  const accepted = friends.filter((f) => f.status === 'accepted')

  function onAdd(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const name = username.trim()
      if (!USERNAME_PATTERN.test(name)) return 'No player has that username.'
      // The username column is case-insensitive, so this is an exact name match.
      const { data: target, error: lookupError } = await supabase
        .from('profiles')
        .select('id')
        .eq('username', name)
        .maybeSingle()
      if (lookupError) return rpcMessage(lookupError)
      if (!target) return 'No player has that username.'

      const { error } = await supabase.rpc('friend_request', { p_target: target.id })
      if (error) return rpcMessage(error)
      setUsername('')
    }, 'Done.')
  }

  function respond(other: string, accept: boolean) {
    run(async () => {
      const { error } = await supabase.rpc('friend_respond', { p_other: other, p_accept: accept })
      if (error) return rpcMessage(error)
    })
  }

  function remove(other: string) {
    run(async () => {
      const { error } = await supabase.rpc('friend_remove', { p_other: other })
      if (error) return rpcMessage(error)
    })
  }

  // Also removes the friendship or request. Undone under Blocked players.
  function block(other: string) {
    run(async () => {
      const { error } = await supabase.rpc('block_user', { p_other: other })
      if (error) return rpcMessage(error)
    }, 'Blocked.')
  }

  return (
    <>
      <form onSubmit={onAdd} className="inline-form">
        <label>
          Add a friend by username
          <input
            name="friend-username"
            placeholder="Username"
            autoComplete="off"
            maxLength={20}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          Send request
        </button>
      </form>
      <Status error={error} info={info} />

      {friends.length === 0 && (
        <p className="empty" style={{ marginTop: '1.25rem' }}>
          No friends yet. Send a request to get started.
        </p>
      )}

      {incoming.length > 0 && (
        <>
          <h3 className="subhead">Requests</h3>
          <ul className="list">
            {incoming.map((f) => (
              <li key={f.user_id}>
                <Person friend={f} detail="Wants to be friends" />
                <span className="row">
                  <button type="button" className="small" disabled={busy} onClick={() => respond(f.user_id, true)}>
                    Accept
                  </button>
                  <button
                    type="button"
                    className="secondary small"
                    disabled={busy}
                    onClick={() => respond(f.user_id, false)}
                  >
                    Decline
                  </button>
                  <button type="button" className="secondary small" disabled={busy} onClick={() => block(f.user_id)}>
                    Block
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {accepted.length > 0 && (
        <>
          <h3 className="subhead">Friends</h3>
          <ul className="list">
            {accepted.map((f) => (
              <li key={f.user_id}>
                <Person
                  friend={f}
                  online={Boolean(f.online)}
                  detail={
                    f.online
                      ? f.current_product
                        ? `In ${productNames[f.current_product] ?? f.current_product}`
                        : 'Online'
                      : lastSeen(f.last_seen_at, now)
                  }
                />
                <span className="row">
                  <button type="button" className="secondary small" disabled={busy} onClick={() => remove(f.user_id)}>
                    Remove
                  </button>
                  <button type="button" className="secondary small" disabled={busy} onClick={() => block(f.user_id)}>
                    Block
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {outgoing.length > 0 && (
        <>
          <h3 className="subhead">Sent</h3>
          <ul className="list">
            {outgoing.map((f) => (
              <li key={f.user_id}>
                <Person friend={f} detail="Request sent" />
                <button type="button" className="secondary small" disabled={busy} onClick={() => remove(f.user_id)}>
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
