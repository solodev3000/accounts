'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { SignOutIcon } from '@/app/ui/icons'

// `to` must be a path on this site.
type Props = { label?: string; to?: string; className?: string; icon?: boolean }

export function SignOutButton({ label = 'Sign out', to = '/login', className = 'secondary', icon = false }: Props) {
  const [busy, setBusy] = useState(false)

  async function onClick() {
    setBusy(true)
    // 'local' ends only this browser's session. The default ('global') would
    // also sign the player out of every game and site using the account.
    await createClient().auth.signOut({ scope: 'local' })
    window.location.assign(to)
  }

  return (
    <button type="button" className={className} onClick={onClick} disabled={busy}>
      {icon && <SignOutIcon size={16} />}
      {label}
    </button>
  )
}
