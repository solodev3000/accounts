'use client'

import { useRef, type ChangeEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Avatar } from '@/app/ui/avatar'
import { PICTURE_BUCKET, PICTURE_PICK_MAX, PICTURE_SIZE, profileProblem } from '@/lib/profile'
import { Status, useRun } from './use-run'

type Props = { userId: string; name: string; url: string | null; banned: boolean }

// Cuts the middle square out of a photo and makes it a small JPEG. Drawing it again also drops
// what the photo file carries besides the picture (where and when it was taken).
async function squareJpeg(file: File): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const side = Math.min(image.width, image.height)
  const canvas = document.createElement('canvas')
  canvas.width = PICTURE_SIZE
  canvas.height = PICTURE_SIZE
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no canvas')
  // see-through parts of a PNG become the page's dark colour, not black
  context.fillStyle = '#15131f'
  context.fillRect(0, 0, PICTURE_SIZE, PICTURE_SIZE)
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    image,
    (image.width - side) / 2,
    (image.height - side) / 2,
    side,
    side,
    0,
    0,
    PICTURE_SIZE,
    PICTURE_SIZE,
  )
  image.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
  if (!blob) throw new Error('no picture')
  return blob
}

// The player's picture: shown wherever their name is, like their name. It goes up as a file in
// their own folder of the 'avatars' bucket, then profile_set_picture() makes it theirs, then the
// older files are removed.
export function PictureForm({ userId, name, url, banned }: Props) {
  const supabase = createClient()
  const input = useRef<HTMLInputElement>(null)
  const { busy, error, info, run } = useRun()
  const bucket = supabase.storage.from(PICTURE_BUCKET)

  // Removes every file in the player's folder except `keep`.
  async function clearOld(keep: string | null): Promise<boolean> {
    const { data, error } = await bucket.list(userId, { limit: 20 })
    if (error) return false
    const old = (data ?? []).map((file) => `${userId}/${file.name}`).filter((path) => path !== keep)
    if (old.length === 0) return true
    const { error: removeError } = await bucket.remove(old)
    return !removeError
  }

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    run(async () => {
      if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(file.type)) return 'Pick a JPEG, PNG or WebP picture.'
      if (file.size > PICTURE_PICK_MAX) return 'That picture is too big. Pick one under 15 MB.'

      let blob: Blob
      try {
        blob = await squareJpeg(file)
      } catch {
        return 'Could not read that picture. Try another one.'
      }

      // Leftovers from an upload that didn't finish would take up the three places in the folder.
      await clearOld(url ? url.slice(url.indexOf(`${userId}/`)) : null)

      const path = `${userId}/${Date.now()}.jpg`
      const { error: uploadError } = await bucket.upload(path, blob, {
        contentType: 'image/jpeg',
        cacheControl: '31536000',
        upsert: false,
      })
      if (uploadError) return 'Could not upload that picture. Try again.'

      const { error: setError } = await supabase.rpc('profile_set_picture', { p_name: path })
      if (setError) {
        await bucket.remove([path])
        return profileProblem(setError)
      }
      await clearOld(path)
    }, 'Picture saved.')
  }

  function onRemove() {
    run(async () => {
      const { error } = await supabase.rpc('profile_clear_picture')
      if (error) return profileProblem(error)
      if (!(await clearOld(null))) return 'Your picture is off your page, but its file could not be removed. Try again.'
    }, 'Picture removed.')
  }

  return (
    <>
      <div className="picture-row">
        <Avatar name={name} seed={userId} url={url} large />
        <div className="stack">
          <div className="row">
            <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" onChange={onPick} />
            <button
              type="button"
              className="small"
              disabled={busy || banned}
              aria-busy={busy}
              onClick={() => input.current?.click()}
            >
              {url ? 'Change picture' : 'Add a picture'}
            </button>
            {url && (
              <button type="button" className="secondary small" disabled={busy} onClick={onRemove}>
                Remove
              </button>
            )}
          </div>
          <span className="muted small-text">
            Shows wherever your name does. We cut out the middle square and make it small.
          </span>
        </div>
      </div>
      <Status error={error} info={info} />
    </>
  )
}
