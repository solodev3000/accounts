'use client'

import { useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { BIO_MAX, profileProblem } from '@/lib/profile'
import { useProfileDraft } from './preview-card'
import { Status, useRun } from './use-run'

// A few lines about the player, shown on their page.
export function BioForm({ bio: saved, banned }: { bio: string; banned: boolean }) {
  const supabase = createClient()
  const [bio, setBio] = useState(saved)
  const { busy, error, info, run } = useRun()
  const { edit } = useProfileDraft()

  function onSave(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const { data, error } = await supabase.rpc('profile_set_bio', { p_bio: bio })
      if (error) return profileProblem(error)
      const kept = (data as string | null) ?? ''
      setBio(kept)
      edit({ bio: kept })
    }, 'Saved.')
  }

  return (
    <form onSubmit={onSave}>
      <label>
        Bio
        <textarea
          name="bio"
          rows={3}
          maxLength={BIO_MAX}
          placeholder="A few words about you"
          disabled={banned}
          value={bio}
          onChange={(e) => {
            setBio(e.target.value)
            edit({ bio: e.target.value })
          }}
        />
      </label>
      <div className="row spread">
        <span className="muted small-text">
          {bio.length}/{BIO_MAX}
        </span>
        <button type="submit" className="small" disabled={busy || banned || bio === saved} aria-busy={busy}>
          Save bio
        </button>
      </div>
      <Status error={error} info={info} />
    </form>
  )
}
