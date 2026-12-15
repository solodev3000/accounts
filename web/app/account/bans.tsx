'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { rpcMessage } from '@/lib/messages'
import { Status, useRun } from './use-run'

export type Ban = {
  product_id: string
  banned_at: string
  banned_until: string
  reason: string | null
  appeal_status: 'open' | 'accepted' | 'refused' | null
  appeal_message: string | null
  appeal_answer: string | null
  appealed_at: string | null
}

type Props = { bans: Ban[]; productNames: Record<string, string>; profileBan: string }

// "2026-12-12 06:28 UTC": the same on the server and in the browser.
function when(at: string): string {
  return `${at.slice(0, 16).replace('T', ' ')} UTC`
}

function BanRow({ ban, product, posting }: { ban: Ban; product: string; posting: boolean }) {
  const supabase = createClient()
  const [message, setMessage] = useState('')
  const { busy, error, info, run } = useRun()

  function onAppeal(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const { error } = await supabase.rpc('ban_appeal', { p_product: ban.product_id, p_message: message })
      if (error) return rpcMessage(error)
      setMessage('')
    }, 'Appeal sent.')
  }

  return (
    <li style={{ display: 'block' }}>
      <div className="item-text">
        <span>
          {posting ? 'Banned from posting' : `Banned from ${product}`} until {when(ban.banned_until)}
        </span>
        <span className="muted">
          Since {when(ban.banned_at)} · {ban.reason ? `Reason: ${ban.reason}` : 'No reason was given.'}
        </span>
        <span className="muted">
          {posting
            ? 'Until then you can\u2019t post, comment, or change your picture, bio or names.'
            : 'Until then you can\u2019t join its official servers.'}
        </span>
      </div>

      {ban.appeal_status === null && (
        <form onSubmit={onAppeal} style={{ marginTop: '0.9rem' }}>
          <label>
            Think this is a mistake? Tell us why. You can appeal once.
            <textarea
              name="appeal"
              rows={3}
              maxLength={1000}
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <div>
            <button type="submit" className="small" disabled={busy || message.trim().length === 0}>
              Send appeal
            </button>
          </div>
        </form>
      )}
      {ban.appeal_status === 'open' && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Your appeal was sent {ban.appealed_at ? when(ban.appealed_at) : ''} and is waiting for an answer.
        </p>
      )}
      {ban.appeal_status === 'refused' && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Your appeal was refused{ban.appeal_answer ? `: ${ban.appeal_answer}` : '.'}
        </p>
      )}
      <Status error={error} info={info} />
    </li>
  )
}

// Shown above everything else on the account page while a ban is in force.
export function Bans({ bans, productNames, profileBan }: Props) {
  return (
    <ul className="list">
      {bans.map((ban) => (
        <BanRow
          key={ban.product_id}
          ban={ban}
          product={productNames[ban.product_id] ?? ban.product_id}
          posting={ban.product_id === profileBan}
        />
      ))}
    </ul>
  )
}
