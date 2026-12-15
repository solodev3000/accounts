'use client'

import { createClient } from '@/lib/supabase/client'
import { Avatar } from '@/app/ui/avatar'
import { pictureUrl, profileProblem, type ProfilePicture } from '@/lib/profile'
import { Status, useRun } from './use-run'

type Props = {
  userId: string
  name: string
  // the chosen picture's id, or null for none (initials)
  picture: string | null
  pictures: ProfilePicture[]
  banned: boolean
}

// The player's picture: one of the premade Monteworks pictures (no uploads). It shows wherever their name does.
export function PictureForm({ userId, name, picture, pictures, banned }: Props) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function choose(id: string) {
    if (id === picture) return
    run(async () => {
      const { error } = await supabase.rpc('profile_set_picture', { p_picture: id })
      if (error) return profileProblem(error)
    }, 'Picture saved.')
  }

  function clear() {
    run(async () => {
      const { error } = await supabase.rpc('profile_clear_picture')
      if (error) return profileProblem(error)
    }, 'Picture removed.')
  }

  const groups = Array.from(new Set(pictures.map((p) => p.grp)))
  return (
    <>
      <div className="picture-row">
        <Avatar name={name} seed={userId} url={picture ? pictureUrl(picture) : null} large />
        <div className="stack">
          <span className="muted small-text">
            {picture
              ? `You're ${pictures.find((p) => p.id === picture)?.name ?? 'a premade picture'}.`
              : 'No picture yet: your initials show instead.'}{' '}
            Pick one below.
          </span>
          {picture && (
            <div>
              <button type="button" className="secondary small" disabled={busy} onClick={clear}>
                No picture
              </button>
            </div>
          )}
        </div>
      </div>
      {banned && (
        <p className="muted small-text" style={{ marginBottom: 0 }}>
          You can&rsquo;t change your picture while you&rsquo;re banned from posting.
        </p>
      )}
      {groups.map((group) => (
        <div key={group}>
          <h3 className="subhead">{group}</h3>
          <div className="picture-grid" role="group" aria-label={`${group} pictures`}>
            {pictures
              .filter((p) => p.grp === group)
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="picture-choice"
                  title={p.name}
                  aria-label={p.name}
                  aria-pressed={p.id === picture}
                  disabled={busy || banned}
                  onClick={() => choose(p.id)}
                >
                  <img src={pictureUrl(p.id)} alt="" width={56} height={56} loading="lazy" decoding="async" />
                </button>
              ))}
          </div>
        </div>
      ))}
      <Status error={error} info={info} />
    </>
  )
}
