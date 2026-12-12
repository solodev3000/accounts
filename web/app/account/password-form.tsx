'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { authMessage } from '@/lib/messages'
import { Status, useRun } from './use-run'

// A sign-in older than 24 hours may not set a password on its own word: the server answers
// reauthentication_needed, a code is emailed, and the password is sent again with that code.
export function PasswordForm() {
  const supabase = createClient()
  const [password, setPassword] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [code, setCode] = useState('')
  const { busy, error, info, run } = useRun()

  function onSubmit(event: FormEvent) {
    event.preventDefault()

    if (needsCode) {
      run(async () => {
        const { error } = await supabase.auth.updateUser({ password, nonce: code.trim() })
        if (error) return authMessage(error)
        setPassword('')
        setCode('')
        setNeedsCode(false)
      }, 'Password saved.')
      return
    }

    run(async () => {
      const { error } = await supabase.auth.updateUser({ password })
      if (!error) {
        setPassword('')
        return
      }
      if (error.code !== 'reauthentication_needed') return authMessage(error)

      const { error: sendError } = await supabase.auth.reauthenticate()
      if (sendError) return authMessage(sendError)
      setCode('')
      setNeedsCode(true)
    }, 'Password saved.')
  }

  // While the code is awaited nothing has been saved, so this replaces the "saved" note.
  const showSent = needsCode && !error

  return (
    <form onSubmit={onSubmit} className="inline-form">
      <label>
        New password
        <input
          type="password"
          name="new-password"
          autoComplete="new-password"
          required
          minLength={8}
          placeholder="At least 8 characters"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {needsCode && (
        <label>
          Code we emailed you
          <input
            type="text"
            name="password-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
      )}
      <button type="submit" disabled={busy}>
        Save password
      </button>
      <div style={{ flexBasis: '100%' }}>
        <Status
          error={error}
          info={showSent ? 'For safety, enter the code we just emailed you, then save again.' : info}
        />
      </div>
    </form>
  )
}
