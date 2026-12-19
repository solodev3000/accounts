'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { USERNAME_PATTERN } from '@/lib/account'
import { profileMessage } from '@/lib/messages'
import { useProfileDraft } from './preview-card'
import { Status, useRun } from './use-run'

type Props = { userId: string; username: string; displayName: string }

export function ProfileForm({ userId, username: initialUsername, displayName: initialDisplayName }: Props) {
  const supabase = createClient()
  const [username, setUsername] = useState(initialUsername)
  const [displayName, setDisplayName] = useState(initialDisplayName)
  const { busy, error, info, run } = useRun()
  const { edit } = useProfileDraft()

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const name = username.trim()
      const shown = displayName.trim()
      if (name && !USERNAME_PATTERN.test(name)) {
        return 'Username must be 3-20 letters, numbers or underscores.'
      }
      if (shown.length > 32) return 'Display name can be up to 32 characters.'

      const { error } = await supabase
        .from('profiles')
        .update({ username: name || null, display_name: shown || null })
        .eq('id', userId)
      if (error) return profileMessage(error)
    }, 'Saved.')
  }

  return (
    <form onSubmit={onSubmit}>
      <div className="field-grid">
        <label>
          Username
          <input
            name="username"
            placeholder="3-20 letters, numbers or _"
            autoComplete="username"
            maxLength={20}
            value={username}
            onChange={(e) => {
              setUsername(e.target.value)
              edit({ username: e.target.value })
            }}
          />
        </label>
        <label>
          Display name
          <input
            name="display-name"
            autoComplete="nickname"
            maxLength={32}
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value)
              edit({ displayName: e.target.value })
            }}
          />
        </label>
      </div>
      <div>
        <button type="submit" disabled={busy}>
          Save
        </button>
      </div>
      <Status error={error} info={info} />
    </form>
  )
}
