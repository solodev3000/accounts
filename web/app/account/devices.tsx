'use client'

import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from './use-run'

export type Device = {
  id: string
  signed_in_at: string
  last_active_at: string
  user_agent: string | null
  ip: string | null
  product_id: string | null
  is_current: boolean
}

type Props = { devices: Device[]; productNames: Record<string, string> }

const FAILED = 'Could not do that. Sign out, sign in again and retry.'

function browser(agent: string): string {
  const name = /Edg\//.test(agent)
    ? 'Edge'
    : /OPR\//.test(agent)
      ? 'Opera'
      : /Firefox\//.test(agent)
        ? 'Firefox'
        : /Chrome\//.test(agent)
          ? 'Chrome'
          : /Safari\//.test(agent)
            ? 'Safari'
            : 'A browser'
  const system = /Windows/.test(agent)
    ? 'Windows'
    : /Android/.test(agent)
      ? 'Android'
      : /iPhone|iPad/.test(agent)
        ? 'iOS'
        : /Mac OS X/.test(agent)
          ? 'macOS'
          : /Linux/.test(agent)
            ? 'Linux'
            : ''
  return system ? `${name} on ${system}` : name
}

// What signed in, as far as the session can tell. Sessions that our own servers made or renewed
// (this website, Steam sign-in) don't carry the player's browser, so those are named by how they
// were made instead.
function what(device: Device, productNames: Record<string, string>): string {
  if (device.product_id) return productNames[device.product_id] ?? device.product_id
  const agent = device.user_agent
  if (!agent || agent.startsWith('node')) return 'This website (accounts.monteworks.com)'
  if (agent.startsWith('UnityPlayer/')) return 'A Monteworks game'
  if (agent.startsWith('Deno/')) return 'Steam sign-in'
  if (agent.startsWith('Mozilla/')) return browser(agent)
  return 'An app'
}

// "2026-12-12 06:28 UTC": the same on the server and in the browser.
function when(at: string): string {
  return `${at.slice(0, 16).replace('T', ' ')} UTC`
}

export function Devices({ devices, productNames }: Props) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const others = devices.filter((device) => !device.is_current).length

  function end(id: string) {
    run(async () => {
      const { error } = await supabase.rpc('session_end', { p_session: id })
      if (error) return FAILED
    }, 'Signed out. It can take up to an hour to take effect there.')
  }

  function endOthers() {
    run(async () => {
      const { error } = await supabase.rpc('sessions_end_others')
      if (error) return FAILED
    }, 'Signed out everywhere else. It can take up to an hour to take effect.')
  }

  return (
    <>
      <ul className="list">
        {devices.map((device) => (
          <li key={device.id}>
            <div className="item">
              <div className="item-text">
                <span>
                  {what(device, productNames)}
                  {device.is_current && (
                    <>
                      {' '}
                      <span className="badge">This device</span>
                    </>
                  )}
                </span>
                <span className="muted">
                  Signed in {when(device.signed_in_at)} · Last active {when(device.last_active_at)}
                  {device.ip && ` · ${device.ip}`}
                </span>
              </div>
            </div>
            {!device.is_current && (
              <button type="button" className="secondary small" disabled={busy} onClick={() => end(device.id)}>
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      {others > 0 && (
        <div style={{ marginTop: '1rem' }}>
          <button type="button" className="secondary" disabled={busy} onClick={endOthers}>
            Sign out everywhere else
          </button>
        </div>
      )}
      <p className="muted" style={{ marginBottom: 0 }}>
        Signing a game out makes it start as a guest (or with Steam) next time. Don&rsquo;t recognise something here?
        Sign it out, then change your password.
      </p>
      <Status error={error} info={info} />
    </>
  )
}
