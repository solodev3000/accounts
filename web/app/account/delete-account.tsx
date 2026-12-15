'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { authMessage, rpcMessage } from '@/lib/messages'
import { Status, useRun } from './use-run'

// Deleting needs a sign-in from the last 15 minutes (see account_delete() in the database), so
// the player confirms with an emailed code, which is a new sign-in. `email` is null for accounts
// with no real address (Steam placeholder): those rely on having just signed in.
export function DeleteAccount({ email }: { email: string | null }) {
  const supabase = createClient()
  const [step, setStep] = useState<'closed' | 'warn' | 'code'>('closed')
  const [code, setCode] = useState('')
  // A code works once, so remember that it went through in case the delete itself fails.
  const [verified, setVerified] = useState(false)
  const { busy, error, info, run } = useRun()

  function onStart() {
    if (!email) return onDelete()
    run(async () => {
      const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } })
      if (error) return authMessage(error)
      setCode('')
      setVerified(false)
      setStep('code')
    })
  }

  function onDelete(event?: FormEvent) {
    event?.preventDefault()
    run(async () => {
      if (email && !verified) {
        const { error } = await supabase.auth.verifyOtp({ email, token: code.trim(), type: 'email' })
        if (error) return authMessage(error)
        setVerified(true)
      }
      const { error } = await supabase.rpc('account_delete')
      if (error) {
        // The code's sign-in is too old by now: start again with a new one.
        if (email && error.message === 'sign_in_again') setStep('warn')
        return rpcMessage(error)
      }
      // The account is gone; this only clears the cookie.
      await supabase.auth.signOut({ scope: 'local' })
      window.location.assign('/login?deleted=1')
      // Stay busy until the browser has left: finishing would refresh a page that no longer has a user.
      await new Promise(() => {})
    })
  }

  if (step === 'closed') {
    return (
      <button type="button" className="danger" onClick={() => setStep('warn')}>
        Delete account
      </button>
    )
  }

  return (
    <>
      <p>
        This erases your profile, posts, characters, saves, in-game money, items, scores and friends in every Monteworks game,
        straight away. <strong>It can’t be undone.</strong>
      </p>
      {step === 'warn' ? (
        <div className="row">
          <button type="button" className="danger" onClick={onStart} disabled={busy} aria-busy={busy}>
            {email ? 'Email me a code to confirm' : 'Delete forever'}
          </button>
          <button type="button" className="secondary" onClick={() => setStep('closed')} disabled={busy}>
            Keep my account
          </button>
        </div>
      ) : (
        <form onSubmit={onDelete}>
          {!verified && (
            <label>
              Code sent to {email}
              <input
                type="text"
                name="delete-code"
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
          <div className="row">
            <button type="submit" className="danger" disabled={busy} aria-busy={busy}>
              Delete forever
            </button>
            <button type="button" className="secondary" onClick={() => setStep('closed')} disabled={busy}>
              Keep my account
            </button>
          </div>
        </form>
      )}
      <Status error={error} info={info} />
    </>
  )
}
