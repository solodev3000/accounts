'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { authMessage } from '@/lib/messages'
import { Status, useRun } from './use-run'

// `email` is null for accounts with no real address (Steam placeholder).
// `pendingEmail` is a change that was started earlier and not yet confirmed.
type Props = { email: string | null; pendingEmail: string | null }

export function EmailForm({ email, pendingEmail }: Props) {
  const supabase = createClient()
  const [pending, setPending] = useState(pendingEmail)
  const [newEmail, setNewEmail] = useState('')
  const [codeNew, setCodeNew] = useState('')
  const [codeCurrent, setCodeCurrent] = useState('')
  // The project confirms a change on both addresses. Each code can be used once,
  // so remember which one already went through in case the other is mistyped.
  const [currentDone, setCurrentDone] = useState(false)
  const [newDone, setNewDone] = useState(false)
  const { busy, error, info, run } = useRun()

  function onSend(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const address = newEmail.trim()
      const { error } = await supabase.auth.updateUser({ email: address })
      if (error) return authMessage(error)
      setPending(address)
      setCodeNew('')
      setCodeCurrent('')
      setCurrentDone(false)
      setNewDone(false)
    }, 'Code sent.')
  }

  function onConfirm(event: FormEvent) {
    event.preventDefault()
    if (!pending) return
    run(async () => {
      if (email && !currentDone) {
        const { error } = await supabase.auth.verifyOtp({
          email,
          token: codeCurrent.trim(),
          type: 'email_change',
        })
        if (error) return `Code for ${email}: ${authMessage(error)}`
        setCurrentDone(true)
      }
      if (!newDone) {
        const { error } = await supabase.auth.verifyOtp({
          email: pending,
          token: codeNew.trim(),
          type: 'email_change',
        })
        if (error) return `Code for ${pending}: ${authMessage(error)}`
        setNewDone(true)
      }
      setPending(null)
      setNewEmail('')
    }, 'Email updated.')
  }

  function onCancel() {
    setPending(null)
  }

  if (pending) {
    return (
      <form onSubmit={onConfirm}>
        <p className="muted">
          {email
            ? 'We sent a 6-digit code to each address. Enter both.'
            : 'We sent a 6-digit code to the new address.'}
        </p>
        {email && !currentDone && (
          <label>
            Code sent to {email}
            <CodeInput value={codeCurrent} onChange={setCodeCurrent} />
          </label>
        )}
        {!newDone && (
          <label>
            Code sent to {pending}
            <CodeInput value={codeNew} onChange={setCodeNew} />
          </label>
        )}
        <div className="row">
          <button type="submit" disabled={busy}>
            Confirm
          </button>
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>
            Use a different email
          </button>
        </div>
        <Status error={error} info={info} />
      </form>
    )
  }

  return (
    <form onSubmit={onSend} className="inline-form">
      <label>
        {email ? 'New email' : 'Email'}
        <input
          type="email"
          name="new-email"
          autoComplete="email"
          required
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
        />
      </label>
      <button type="submit" disabled={busy}>
        {email ? 'Change email' : 'Add email'}
      </button>
      <div style={{ flexBasis: '100%' }}>
        <Status error={error} info={info} />
      </div>
    </form>
  )
}

function CodeInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}
