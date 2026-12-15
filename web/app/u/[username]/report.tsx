'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { REPORT_KINDS, REPORT_REASONS, profileProblem, type ReportKind } from '@/lib/profile'

type Props = {
  // the player whose thing it is
  target: string
  // What may be reported from here: one kind (a post, a comment), or a choice (the page's picture, bio, name).
  kinds: ReportKind[]
  // the post or comment
  item?: number
}

// A small "Report" link that opens a short form in place. Reports go to the admins (see /admin).
export function ReportButton({ target, kinds, item }: Props) {
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<ReportKind>(kinds[0])
  const [reason, setReason] = useState('')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function onSend(event: FormEvent) {
    event.preventDefault()
    if (busy || !reason) return
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('profile_report', {
      p_user: target,
      p_kind: kind,
      p_reason: reason,
      p_detail: detail.trim(),
      p_item: item ?? null,
    })
    setBusy(false)
    if (error) return setError(profileProblem(error))
    setSent(true)
  }

  if (sent) return <span className="muted small-text">Thanks. An admin will take a look.</span>

  if (!open) {
    return (
      <button type="button" className="link quiet" onClick={() => setOpen(true)}>
        Report
      </button>
    )
  }

  return (
    <form onSubmit={onSend} className="report-form">
      {kinds.length > 1 && (
        <label>
          What&rsquo;s wrong with
          <select value={kind} onChange={(e) => setKind(e.target.value as ReportKind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {REPORT_KINDS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Why
        <select required value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="" disabled>
            Pick a reason
          </option>
          {REPORT_REASONS.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Anything else? (optional)
        <textarea rows={2} maxLength={500} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </label>
      <div className="row">
        <button type="submit" className="danger small" disabled={busy || !reason} aria-busy={busy}>
          Send report
        </button>
        <button type="button" className="secondary small" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
