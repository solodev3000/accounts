'use server'

import { createClient } from '@/lib/supabase/server'
import { rpcMessage } from '@/lib/messages'

export type HandoffState = { error?: string; url?: string }

// Creates the one-time code as the signed-in user and returns the URL to send
// the browser to. Whether the product may use this redirect_uri is decided by
// handoff_create() in the database; nothing here second-guesses it.
export async function continueHandoff(_previous: HandoffState, form: FormData): Promise<HandoffState> {
  const product = String(form.get('product') ?? '')
  const redirectUri = String(form.get('redirect_uri') ?? '')
  const codeChallenge = String(form.get('code_challenge') ?? '')
  const state = String(form.get('state') ?? '')

  const supabase = await createClient()
  const { data: code, error } = await supabase.rpc('handoff_create', {
    p_product: product,
    p_redirect_uri: redirectUri,
    p_code_challenge: codeChallenge,
  })
  if (error || typeof code !== 'string') {
    return { error: rpcMessage(error) }
  }

  let url: URL
  try {
    // Works for https URLs and for app schemes such as mygame://login.
    url = new URL(redirectUri)
  } catch {
    return { error: rpcMessage({ message: 'redirect_not_allowed' }) }
  }
  // Not an allow-list (the database has that): these schemes would run script
  // on this site instead of leaving it, so they are never a valid destination.
  if (['javascript:', 'data:', 'vbscript:', 'blob:'].includes(url.protocol)) {
    return { error: rpcMessage({ message: 'redirect_not_allowed' }) }
  }
  url.searchParams.set('code', code)
  if (state) url.searchParams.set('state', state)
  return { url: url.toString() }
}
