// Shared-account login for other websites. No dependencies; load it from the accounts site.
//
//   import { startLogin, completeLogin } from 'https://accounts.example.com/accounts-sdk.js'
//
//   // 1. On your "Sign in" button:
//   await startLogin({
//     accountsUrl: 'https://accounts.example.com',
//     product: 'my-site',                                  // products.id
//     redirectUri: 'https://my-site.example.com/login/done' // must be listed in products.redirect_uris
//   })
//
//   // 2. On the redirectUri page (returns null if the URL carries no login result):
//   const session = await completeLogin({
//     supabaseUrl: 'https://abcdefgh.supabase.co',
//     anonKey: '<publishable or anon key>',
//     redirectUri: 'https://my-site.example.com/login/done' // same value as in step 1
//   })
//   if (session) {
//     await supabase.auth.setSession({
//       access_token: session.access_token,
//       refresh_token: session.refresh_token,
//     })
//   }
//
// completeLogin throws an Error whose .code is one of: 'state_mismatch', 'network_error',
// or the error code returned by the server (for example 'invalid_code').
// Both steps must run in the same browser tab: the verifier lives in sessionStorage.

const VERIFIER_KEY = 'accounts-sdk:verifier'
const STATE_KEY = 'accounts-sdk:state'

function base64url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomString(byteCount) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteCount)))
}

function fail(code, message) {
  const error = new Error(message || code)
  error.code = code
  return error
}

/**
 * Sends the browser to the accounts site to sign in.
 * @param {{ accountsUrl: string, product: string, redirectUri: string }} options
 * @returns {Promise<void>}
 */
export async function startLogin({ accountsUrl, product, redirectUri }) {
  // 32 random bytes -> 43 base64url characters, for both the verifier and its SHA-256 challenge.
  const verifier = randomString(32)
  const state = randomString(16)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = base64url(new Uint8Array(digest))

  sessionStorage.setItem(VERIFIER_KEY, verifier)
  sessionStorage.setItem(STATE_KEY, state)

  const url = new URL('/authorize', accountsUrl)
  url.searchParams.set('product', product)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('state', state)
  window.location.assign(url.toString())
}

/**
 * Finishes a login on the redirectUri page.
 * @param {{ supabaseUrl: string, anonKey: string, redirectUri: string }} options
 * @returns {Promise<null | { access_token: string, refresh_token: string, expires_in: number,
 *   expires_at: number, token_type: string, user: object }>} the session, or null if this page
 *   load is not the end of a login.
 */
export async function completeLogin({ supabaseUrl, anonKey, redirectUri }) {
  const here = new URL(window.location.href)
  const code = here.searchParams.get('code')
  const state = here.searchParams.get('state')
  if (!code) return null

  // Take the code out of the address bar and history right away.
  here.searchParams.delete('code')
  here.searchParams.delete('state')
  window.history.replaceState(window.history.state, '', here.pathname + here.search + here.hash)

  const verifier = sessionStorage.getItem(VERIFIER_KEY)
  const expectedState = sessionStorage.getItem(STATE_KEY)
  sessionStorage.removeItem(VERIFIER_KEY)
  sessionStorage.removeItem(STATE_KEY)

  if (!verifier || !expectedState || state !== expectedState) {
    throw fail('state_mismatch', 'This login was not started from this tab.')
  }

  let response
  try {
    response = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/functions/v1/handoff-exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
      },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: redirectUri }),
    })
  } catch {
    throw fail('network_error', 'Could not reach the login server.')
  }

  const body = await response.json().catch(() => null)
  if (!response.ok || !body || !body.session) {
    throw fail((body && body.error) || 'exchange_failed')
  }
  return body.session
}
