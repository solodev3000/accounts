'use client'

import { useActionState, useEffect } from 'react'
import { SignOutButton } from '@/app/account/sign-out'
import { AlertIcon } from '@/app/ui/icons'
import { continueHandoff, type HandoffState } from './actions'

type Props = {
  product: string
  redirectUri: string
  codeChallenge: string
  state: string
  loginUrl: string
}

const initial: HandoffState = {}

export function AuthorizeForm({ product, redirectUri, codeChallenge, state, loginUrl }: Props) {
  const [result, action, pending] = useActionState(continueHandoff, initial)

  // The target may be another site or an app scheme (mygame://...), so leave
  // with a plain browser navigation instead of the Next.js router.
  useEffect(() => {
    if (result.url) window.location.assign(result.url)
  }, [result.url])

  const leaving = pending || Boolean(result.url)

  return (
    <>
      <form action={action}>
        <input type="hidden" name="product" value={product} />
        <input type="hidden" name="redirect_uri" value={redirectUri} />
        <input type="hidden" name="code_challenge" value={codeChallenge} />
        <input type="hidden" name="state" value={state} />
        <button type="submit" className="block" disabled={leaving} aria-busy={leaving}>
          Continue
        </button>
      </form>
      <div className="auth-links center">
        <SignOutButton label="Use another account" to={loginUrl} className="link" />
      </div>
      {result.error && (
        <p className="notice error" role="alert">
          <AlertIcon size={16} />
          {result.error}
        </p>
      )}
    </>
  )
}
