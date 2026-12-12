'use client'

import type { UserIdentity } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'
import { env } from '@/lib/env'
import { authMessage } from '@/lib/messages'
import { OAUTH_PROVIDERS, callbackUrl, providerName, realEmail, type OAuthProviderId } from '@/lib/account'
import { ProviderIcon } from '@/app/ui/icons'
import { Status, useRun } from './use-run'

// Steam is listed with the rest but lives in platform_links, not in the Supabase identities.
export type SteamLink = { platform_user_id: string } | null

export function Identities({ identities, steam }: { identities: UserIdentity[]; steam: SteamLink }) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  // The placeholder email identity of a Steam-created account is not a way to
  // sign in here, so it is neither listed nor counted.
  const usable = identities.filter(
    (i) => i.provider !== 'email' || realEmail(i.identity_data?.email as string | undefined),
  )
  // Steam signs in here too, so it counts as a way in.
  const ways = usable.length + (steam ? 1 : 0)
  const canUnlink = ways > 1
  const missing = OAUTH_PROVIDERS.filter((p) => !identities.some((i) => i.provider === p.id))

  function onLink(provider: OAuthProviderId) {
    if (provider === 'google') {
      window.location.assign('/auth/google?link=1&next=/account')
      return
    }
    run(async () => {
      // On success the browser leaves for the provider and returns via /auth/callback.
      const { error } = await supabase.auth.linkIdentity({
        provider,
        options: { redirectTo: callbackUrl(env.siteUrl, '/account') },
      })
      if (error) return authMessage(error)
    })
  }

  function onLinkSteam() {
    window.location.assign('/auth/steam?link=1&next=/account')
  }

  function onUnlinkSteam() {
    run(async () => {
      const { error } = await supabase.functions.invoke('steam-web', { body: { action: 'unlink' } })
      if (error) return 'Could not remove Steam. Add another sign-in method first, then try again.'
    }, 'Removed.')
  }

  function onUnlink(identity: UserIdentity) {
    run(async () => {
      const { error } = await supabase.auth.unlinkIdentity(identity)
      if (error) return authMessage(error)
    }, 'Removed.')
  }

  return (
    <>
      <ul className="list">
        {usable.map((identity) => {
          const address = identity.identity_data?.email as string | undefined
          return (
            <li key={identity.identity_id}>
              <div className="item">
                <span className="item-icon">
                  <ProviderIcon provider={identity.provider} />
                </span>
                <div className="item-text">
                  <span>{providerName(identity.provider)}</span>
                  {address && <span className="muted">{address}</span>}
                </div>
              </div>
              {canUnlink && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy}
                  onClick={() => onUnlink(identity)}
                >
                  Remove
                </button>
              )}
            </li>
          )
        })}
        <li>
          <div className="item">
            <span className="item-icon">
              <ProviderIcon provider="steam" />
            </span>
            <div className="item-text">
              <span>Steam</span>
              <span className="muted">{steam ? `Steam ID ${steam.platform_user_id}` : 'Not linked'}</span>
            </div>
          </div>
          {steam ? (
            canUnlink && (
              <button type="button" className="secondary small" disabled={busy} onClick={onUnlinkSteam}>
                Remove
              </button>
            )
          ) : (
            <button type="button" className="small" disabled={busy} onClick={onLinkSteam}>
              Link
            </button>
          )}
        </li>
        {missing.map((p) => (
          <li key={p.id}>
            <div className="item">
              <span className="item-icon">
                <ProviderIcon provider={p.id} />
              </span>
              <div className="item-text">
                <span>{p.name}</span>
                <span className="muted">Not linked</span>
              </div>
            </div>
            <button type="button" className="small" disabled={busy} onClick={() => onLink(p.id)}>
              Link
            </button>
          </li>
        ))}
      </ul>
      {!canUnlink && ways === 1 && (
        <p className="muted" style={{ margin: '1rem 0 0' }}>Add another sign-in method before removing this one.</p>
      )}
      <Status error={error} info={info} />
    </>
  )
}
