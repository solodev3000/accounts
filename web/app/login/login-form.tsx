'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { env } from '@/lib/env'
import { authMessage } from '@/lib/messages'
import { SIGN_IN_PROVIDERS, callbackUrl, type SignInProviderId } from '@/lib/account'
import { AlertIcon, CheckIcon, ProviderIcon } from '@/app/ui/icons'

type Mode = 'code' | 'password' | 'signup' | 'forgot'
type Step = 'start' | 'verify' | 'newpass'

const START_BUTTON: Record<Mode, string> = {
  code: 'Email me a code',
  password: 'Sign in',
  signup: 'Create account',
  forgot: 'Send reset code',
}

const START_HEADING: Record<Mode, { title: string; text: string }> = {
  code: { title: 'Welcome back', text: 'We will email you a 6-digit code. No password needed.' },
  password: { title: 'Welcome back', text: 'Sign in with your email and password.' },
  signup: { title: 'Create your account', text: 'Pick a password, then confirm your email with a code.' },
  forgot: { title: 'Reset your password', text: 'We will email you a code to set a new one.' },
}

type Props = { next: string; failed: boolean; deleted: boolean }

export function LoginForm({ next, failed, deleted }: Props) {
  const supabase = createClient()
  const [mode, setMode] = useState<Mode>('code')
  const [step, setStep] = useState<Step>('start')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(failed ? 'Sign-in did not finish. Try again.' : '')
  const [info, setInfo] = useState(deleted ? 'Your account was deleted.' : '')

  // A full page load, so the server sees the new session cookie. `next` was
  // already checked on the server to be a path on this site.
  const finish = () => window.location.assign(next)

  function switchMode(to: Mode) {
    setMode(to)
    setStep('start')
    setToken('')
    setPassword('')
    setError('')
    setInfo('')
  }

  async function sendCode(): Promise<boolean> {
    const address = email.trim()
    if (mode === 'code') {
      const { error } = await supabase.auth.signInWithOtp({
        email: address,
        options: { shouldCreateUser: true },
      })
      if (error) return fail(error)
    } else if (mode === 'forgot') {
      const { error } = await supabase.auth.resetPasswordForEmail(address)
      if (error) return fail(error)
    } else {
      const { error } = await supabase.auth.resend({ type: 'signup', email: address })
      if (error) return fail(error)
    }
    return true
  }

  function fail(error: { code?: string; message?: string }): false {
    setError(authMessage(error))
    return false
  }

  async function onStart() {
    const address = email.trim()
    if (mode === 'code' || mode === 'forgot') {
      if (await sendCode()) setStep('verify')
      return
    }
    if (mode === 'password') {
      const { error } = await supabase.auth.signInWithPassword({ email: address, password })
      if (!error) return finish()
      if (error.code === 'email_not_confirmed') {
        // Account exists but was never confirmed: send a fresh code and finish that step.
        setMode('signup')
        const { error: resendError } = await supabase.auth.resend({ type: 'signup', email: address })
        if (resendError) return void fail(resendError)
        setStep('verify')
        return
      }
      return void fail(error)
    }
    // signup
    const { data, error } = await supabase.auth.signUp({ email: address, password })
    if (error) return void fail(error)
    if (data.session) return finish()
    // For an email that is already registered, Supabase returns a placeholder
    // user with no identities and sends nothing.
    if (data.user && data.user.identities?.length === 0) {
      setError('That email already has an account. Sign in instead.')
      return
    }
    setStep('verify')
  }

  async function onVerify() {
    // 'email' covers both sign-in codes and sign-up confirmation codes
    // ('signup' and 'magiclink' are deprecated). Password reset needs 'recovery'.
    const { error } = await supabase.auth.verifyOtp({
      email: email.trim(),
      token: token.trim(),
      type: mode === 'forgot' ? 'recovery' : 'email',
    })
    if (error) return void fail(error)
    if (mode === 'forgot') {
      setPassword('')
      setStep('newpass')
      return
    }
    finish()
  }

  async function onNewPassword() {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) return void fail(error)
    finish()
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setInfo('')
    try {
      if (step === 'start') await onStart()
      else if (step === 'verify') await onVerify()
      else await onNewPassword()
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function onResend() {
    if (busy) return
    setBusy(true)
    setError('')
    setInfo('')
    try {
      if (await sendCode()) setInfo('New code sent.')
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function onOAuth(provider: SignInProviderId) {
    setError('')
    // Google runs on this site, so its screen shows our domain (see lib/google.ts).
    // Steam is not a Supabase provider at all and always runs on this site (see lib/steam.ts).
    if (provider === 'google' || provider === 'steam') {
      window.location.assign(`/auth/${provider}?next=${encodeURIComponent(next)}`)
      return
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: callbackUrl(env.siteUrl, next) },
    })
    if (error) fail(error)
  }

  const needsPassword = mode === 'password' || mode === 'signup'
  const heading =
    step === 'verify'
      ? { title: 'Check your email', text: `Enter the 6-digit code we sent to ${email.trim()}.` }
      : step === 'newpass'
        ? { title: 'Choose a new password', text: 'Use at least 8 characters.' }
        : START_HEADING[mode]

  return (
    <div className="card auth-card">
      <header className="auth-head">
        <h1>{heading.title}</h1>
        <p className="muted">{heading.text}</p>
      </header>

      {step === 'start' && mode !== 'forgot' && (
        <div className="segmented">
          <button
            type="button"
            aria-pressed={mode !== 'signup'}
            onClick={() => mode === 'signup' && switchMode('code')}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={mode === 'signup'}
            onClick={() => mode !== 'signup' && switchMode('signup')}
          >
            Create account
          </button>
        </div>
      )}

      <form onSubmit={onSubmit}>
        {step === 'start' && (
          <>
            <label>
              Email
              <input
                type="email"
                name="email"
                autoComplete="email"
                placeholder="you@example.com"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {needsPassword && (
              <label>
                Password
                <input
                  type="password"
                  name="password"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  placeholder={mode === 'signup' ? 'At least 8 characters' : undefined}
                  required
                  minLength={mode === 'signup' ? 8 : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
            <button type="submit" className="block" disabled={busy} aria-busy={busy}>
              {START_BUTTON[mode]}
            </button>
          </>
        )}

        {step === 'verify' && (
          <>
            <label>
              Code
              <input
                className="code-input"
                type="text"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="000000"
                required
                autoFocus
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <button type="submit" className="block" disabled={busy} aria-busy={busy}>
              Continue
            </button>
          </>
        )}

        {step === 'newpass' && (
          <>
            <label>
              New password
              <input
                type="password"
                name="new-password"
                autoComplete="new-password"
                required
                minLength={8}
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button type="submit" className="block" disabled={busy} aria-busy={busy}>
              Save and continue
            </button>
          </>
        )}
      </form>

      {error && (
        <p className="notice error" role="alert">
          <AlertIcon size={16} />
          {error}
        </p>
      )}
      {info && (
        <p className="notice ok" role="status">
          <CheckIcon size={16} />
          {info}
        </p>
      )}

      {step === 'verify' && (
        <div className="auth-links">
          <button type="button" className="link" onClick={onResend} disabled={busy}>
            Send a new code
          </button>
          <button type="button" className="link" onClick={() => switchMode(mode)}>
            Use a different email
          </button>
        </div>
      )}

      {step === 'start' && mode === 'code' && (
        <div className="auth-links center">
          <button type="button" className="link" onClick={() => switchMode('password')}>
            Use a password instead
          </button>
        </div>
      )}
      {step === 'start' && mode === 'password' && (
        <div className="auth-links">
          <button type="button" className="link" onClick={() => switchMode('code')}>
            Use an email code instead
          </button>
          <button type="button" className="link" onClick={() => switchMode('forgot')}>
            Forgot password?
          </button>
        </div>
      )}
      {step === 'start' && mode === 'forgot' && (
        <div className="auth-links center">
          <button type="button" className="link" onClick={() => switchMode('password')}>
            Back to sign in
          </button>
        </div>
      )}

      {step === 'start' && mode !== 'forgot' && (
        <>
          <div className="divider">or</div>
          <div className="stack">
            {SIGN_IN_PROVIDERS.map((p) => (
              <button key={p.id} type="button" className="secondary oauth" onClick={() => onOAuth(p.id)}>
                <ProviderIcon provider={p.id} />
                Continue with {p.name}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
