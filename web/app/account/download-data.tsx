'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { AlertIcon } from '@/app/ui/icons'

// Saves everything the account holds as one JSON file (account_export() in the database).
export function DownloadData() {
  const supabase = createClient()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function download() {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const { data, error } = await supabase.rpc('account_export')
      if (error || !data) {
        setFailed(true)
        return
      }
      const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = `monteworks-account-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div>
        <button type="button" className="secondary" disabled={busy} onClick={download}>
          {busy ? 'Preparing…' : 'Download my data'}
        </button>
      </div>
      {failed && (
        <p className="notice error" role="alert">
          <AlertIcon size={16} />
          Could not prepare the file. Sign out, sign in again and retry.
        </p>
      )}
    </>
  )
}
