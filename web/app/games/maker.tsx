'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import {
  ARCADE_BUCKET,
  ARCADE_GAMES_HOST,
  ARCADE_SITE,
  FILE_PART,
  GAME_FILE_KINDS,
  GAME_SANDBOX,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_GAME_BYTES,
  MAX_PICTURE_BYTES,
  SKIPPED_FILE_KINDS,
  megabytes,
} from '@/lib/arcade'
import { readZip } from './zip'

// A player's own games on the Monteworks Arcade: what they have sent in, how each is doing, and the form that
// sends a game (or a new version of one). The files go straight from the browser into storage, into a folder
// the database made for this sending; the database decides what may go in and checks it all again at the end.
// Nothing here makes a game public: that is the reviewer's button on the admin page.

type Upload = {
  id: string
  slug: string
  name: string
  blurb: string
  how_to: string[]
  category: string
  tags: string[]
  phones: boolean
  players: string
  status: string
  files: number
  bytes: number
  note: string
  created_at: string
  submitted_at: string | null
}
type Game = { slug: string; name: string; status: string; plays: number }
type Category = { id: string; name: string }
type GameFile = { path: string; size: number; open: () => Promise<Blob> }
type Details = { slug: string; name: string; category: string; blurb: string; players: string; phones: boolean }

const BLANK: Details = { slug: '', name: '', category: 'arcade', blurb: '', players: '1 player', phones: false }
const number = new Intl.NumberFormat('en-US')

const PROBLEMS: Record<string, string> = {
  name_taken: 'Another game already has that name. Pick a different one.',
  bad_name: 'The name needs at least two letters or numbers.',
  bad_picture: 'The picture must be a JPG, PNG or WebP.',
  not_yours: 'That game belongs to someone else.',
  too_many_today: 'That is the most you can send in one day. Try again tomorrow.',
  too_many_waiting: 'You have three games waiting for review. Wait for one to be looked at first.',
  sign_in_needed: 'Sign in with a full account (not a guest) to upload.',
  no_index: 'The game needs a file called index.html at the top.',
  no_picture: 'The picture did not arrive. Try again.',
  too_big: 'The game is too big.',
  not_a_zip: 'That file could not be opened as a zip.',
  zip_too_big: 'That zip is too big to open here.',
  zip_locked: 'That zip has a password. Make one without.',
  zip_kind: 'That zip is packed in a way this page cannot open. Make a standard .zip.',
}
const problemOf = (message: string | undefined, fallback: string) =>
  Object.entries(PROBLEMS).find(([code]) => (message ?? '').includes(code))?.[1] ?? fallback

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

// Turns what was picked (a zip's entries, or a folder) into the game's files: junk left out, an outer folder
// removed so index.html is at the top, and every name checked. Returns the files, or what is wrong.
function prepare(picked: GameFile[]): { files: GameFile[] } | { problem: string } {
  let files = picked
    .map((file) => ({ ...file, path: file.path.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '') }))
    .filter((file) => {
      const parts = file.path.split('/')
      const kind = (parts[parts.length - 1].split('.').pop() ?? '').toLowerCase()
      return (
        !parts.some((part) => part.startsWith('.') || part === '__MACOSX') &&
        !SKIPPED_FILE_KINDS.includes(kind) &&
        !/^(thumbs\.db|license|readme)$/i.test(parts[parts.length - 1])
      )
    })
  // game.zip often holds one folder with the game inside
  for (let depth = 0; depth < 3 && !files.some((file) => file.path === 'index.html'); depth++) {
    const tops = new Set(files.map((file) => file.path.split('/')[0]))
    if (tops.size !== 1 || files.some((file) => !file.path.includes('/'))) break
    files = files.map((file) => ({ ...file, path: file.path.slice(file.path.indexOf('/') + 1) }))
  }
  files = files.filter((file) => !file.path.startsWith('_arcade/'))
  if (!files.some((file) => file.path === 'index.html')) {
    return { problem: 'There is no index.html at the top of the game. That is the page the Arcade opens.' }
  }
  const odd = files.filter((file) => {
    const parts = file.path.split('/')
    const kind = (parts[parts.length - 1].split('.').pop() ?? '').toLowerCase()
    return file.path.length > 200 || !parts.every((part) => FILE_PART.test(part)) || !GAME_FILE_KINDS.includes(kind)
  })
  if (odd.length > 0) {
    const shown = odd.slice(0, 4).map((file) => file.path).join(', ')
    return {
      problem: `These files can’t be uploaded: ${shown}${odd.length > 4 ? ` and ${odd.length - 4} more` : ''}. Take them out, or rename them using plain letters and numbers.`,
    }
  }
  if (files.length > MAX_FILES) return { problem: `That is ${files.length} files. A game can have ${MAX_FILES} at most.` }
  const big = files.find((file) => file.size > MAX_FILE_BYTES)
  if (big) return { problem: `${big.path} is ${megabytes(big.size)}. One file can be ${megabytes(MAX_FILE_BYTES)} at most.` }
  const total = files.reduce((sum, file) => sum + file.size, 0)
  if (total > MAX_GAME_BYTES) return { problem: `The game is ${megabytes(total)}. It can be ${megabytes(MAX_GAME_BYTES)} at most.` }
  return { files }
}

const STATUS: Record<string, [string, string]> = {
  pending: ['Waiting for review', 'badge neutral'],
  live: ['Live', 'badge'],
  rejected: ['Sent back', 'badge neutral'],
}

export function MakerGames({ userId }: { userId: string }) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const [uploads, setUploads] = useState<Upload[] | null>(null)
  const [games, setGames] = useState<Game[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [failed, setFailed] = useState('')
  const [form, setForm] = useState<Details | null>(null)
  const [howTo, setHowTo] = useState('')
  const [tags, setTags] = useState('')
  const [files, setFiles] = useState<GameFile[] | null>(null)
  const [filesNote, setFilesNote] = useState('')
  const [picture, setPicture] = useState<File | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [trying, setTrying] = useState('')
  const folderInput = useRef<HTMLInputElement>(null)

  async function load() {
    const [mine, own, cats] = await Promise.all([
      supabase
        .from('arcade_uploads')
        .select('id, slug, name, blurb, how_to, category, tags, phones, players, status, files, bytes, note, created_at, submitted_at')
        .eq('owner_id', userId)
        .in('status', ['pending', 'live', 'rejected'])
        .order('created_at', { ascending: false })
        .limit(40),
      supabase.from('arcade_games').select('slug, name, status, plays').eq('owner_id', userId),
      supabase.from('arcade_categories').select('id, name').order('position'),
    ])
    if (mine.error) return setFailed('Could not load your games.')
    setFailed('')
    setUploads((mine.data ?? []) as Upload[])
    setGames((own.data ?? []) as Game[])
    setCategories((cats.data ?? []) as Category[])
  }

  useEffect(() => {
    load()
    // the folder picker's attribute isn't one React knows
    folderInput.current?.setAttribute('webkitdirectory', '')
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function open(from: Upload | null) {
    const owned = from && games.some((game) => game.slug === from.slug)
    setForm(
      from
        ? { slug: owned ? from.slug : '', name: from.name, category: from.category, blurb: from.blurb, players: from.players, phones: from.phones }
        : { ...BLANK },
    )
    setHowTo(from ? from.how_to.join('\n') : '')
    setTags(from ? from.tags.join('\n') : '')
    setFiles(null)
    setFilesNote('')
    setPicture(null)
    setAgreed(false)
    setProgress(null)
    setTrying('')
  }

  function set<K extends keyof Details>(key: K, value: Details[K]) {
    setForm((now) => (now ? { ...now, [key]: value } : now))
  }

  function take(picked: GameFile[]) {
    const result = prepare(picked)
    if ('problem' in result) {
      setFiles(null)
      setFilesNote(result.problem)
    } else {
      setFiles(result.files)
      setFilesNote('')
    }
  }

  async function onZip(file: File | undefined) {
    if (!file) return
    try {
      take(await readZip(file))
    } catch (problem) {
      setFiles(null)
      setFilesNote(problemOf((problem as Error).message, 'That file could not be opened as a zip.'))
    }
  }

  function onFolder(list: FileList | null) {
    if (!list || list.length === 0) return
    take(
      [...list].map((file) => ({
        path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
        size: file.size,
        open: async () => file,
      })),
    )
  }

  function onPicture(file: File | undefined) {
    if (!file) return setPicture(null)
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > MAX_PICTURE_BYTES) {
      setPicture(null)
      setFilesNote(`The picture must be a JPG, PNG or WebP of ${megabytes(MAX_PICTURE_BYTES)} at most.`)
      return
    }
    setFilesNote('')
    setPicture(file)
  }

  function onSend(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    run(async () => {
      if (!files) return 'Choose the game’s files first.'
      if (!picture) return 'Choose a picture for the game.'
      if (!agreed) return 'Tick the box to say the game is yours to share.'
      const pictureKind = picture.type === 'image/png' ? 'png' : picture.type === 'image/webp' ? 'webp' : 'jpg'

      const started = await supabase.rpc('arcade_upload_start', {
        p_game: { ...form, how_to: lines(howTo), tags: lines(tags), poster: pictureKind },
      })
      if (started.error || !started.data) return problemOf(started.error?.message, 'The upload could not start. Try again.')
      const id = (started.data as { id: string }).id

      const all: GameFile[] = [...files, { path: `_arcade/poster.${pictureKind}`, size: picture.size, open: async () => picture }]
      const total = all.reduce((sum, file) => sum + file.size, 0) || 1
      let done = 0
      let stopped = ''
      setProgress({ done: 0, total })
      const queue = [...all]
      const send = async (file: GameFile) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const body = await file.open()
          const { error: problem } = await supabase.storage
            .from(ARCADE_BUCKET)
            .upload(`${id}/${file.path}`, body, { contentType: 'application/octet-stream', upsert: false })
          if (!problem) return true
        }
        return false
      }
      const worker = async () => {
        while (queue.length > 0 && !stopped) {
          const file = queue.shift() as GameFile
          let sent = false
          try {
            sent = await send(file)
          } catch (problem) {
            stopped = problemOf((problem as Error).message, '')
          }
          if (!sent) {
            stopped ||= `The upload stopped at ${file.path}. Check your connection and send it again.`
            return
          }
          done += file.size
          setProgress({ done, total })
        }
      }
      await Promise.all([worker(), worker(), worker()])
      if (stopped) {
        setProgress(null)
        return stopped
      }

      const sent = await supabase.rpc('arcade_upload_submit', { p_upload: id })
      setProgress(null)
      if (sent.error) return problemOf(sent.error.message, 'The game went up but could not be sent for review. Try again.')
      await load()
      setForm(null)
    }, 'Sent. We’ll look at it soon; this page shows when it goes live.')
  }

  function withdraw(upload: Upload) {
    run(async () => {
      const { error: problem } = await supabase.rpc('arcade_upload_withdraw', { p_upload: upload.id })
      if (problem) return 'That could not be taken back. It may have just been reviewed.'
      await load()
    }, 'Taken back.')
  }

  if (form) {
    const total = files ? files.reduce((sum, file) => sum + file.size, 0) : 0
    return (
      <form onSubmit={onSend}>
        <h3 className="subhead">{form.slug ? `A new version of ${form.name}` : 'Upload a game'}</h3>
        <div className="field-grid">
          <label>
            Name
            <input required minLength={2} maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label>
            Category
            <select value={form.category} onChange={(e) => set('category', e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Players
            <input maxLength={30} value={form.players} onChange={(e) => set('players', e.target.value)} />
          </label>
        </div>
        <label>
          What it is (a line or two)
          <textarea required rows={3} maxLength={300} value={form.blurb} onChange={(e) => set('blurb', e.target.value)} />
        </label>
        <label>
          How to play (a line each)
          <textarea rows={4} value={howTo} onChange={(e) => setHowTo(e.target.value)} />
        </label>
        <label>
          Tags (a line each, optional)
          <textarea rows={2} value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <div className="row" style={{ margin: '0.8rem 0' }}>
          <label>
            <input type="checkbox" checked={form.phones} onChange={(e) => set('phones', e.target.checked)} /> Works on
            phones
          </label>
        </div>

        <h3 className="subhead">The game</h3>
        <p className="muted">
          A web game: a folder with an index.html at the top and everything it needs beside it. Send it as a .zip, or
          pick the folder. Up to {MAX_FILES} files and {megabytes(MAX_GAME_BYTES)}.
        </p>
        <div className="field-grid">
          <label>
            A .zip of the game
            <input type="file" accept=".zip,application/zip" disabled={busy} onChange={(e) => onZip(e.target.files?.[0])} />
          </label>
          <label>
            Or the game’s folder
            <input ref={folderInput} type="file" multiple disabled={busy} onChange={(e) => onFolder(e.target.files)} />
          </label>
          <label>
            Picture for its card (16:9, JPG, PNG or WebP)
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => onPicture(e.target.files?.[0])}
            />
          </label>
        </div>
        {files && (
          <p className="notice ok" role="status">
            Ready: {number.format(files.length)} files, {megabytes(total)}.
          </p>
        )}
        {filesNote && (
          <p className="notice error" role="alert">
            {filesNote}
          </p>
        )}

        <h3 className="subhead">Before you send it</h3>
        <ul className="rules">
          <li>It must be your own game, or one you have the right to share. Nothing copied from someone else.</li>
          <li>Nothing hateful, sexual or illegal, and nothing that tries to trick or harm players.</li>
          <li>It must work on its own: no ads, no trackers, and no loading things from other websites.</li>
          <li>It stays yours. You let Monteworks show it on the Arcade for free, and you can ask for it to be taken down.</li>
          <li>We play every game before it goes live, and may send it back or take it down later.</li>
          <li>Games can’t keep saves in the browser yet, so a round should stand on its own.</li>
        </ul>
        <label>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> This game is mine to
          share and follows these rules
        </label>

        {progress && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress.done / progress.total) * 100)}>
            <span style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
            <small>
              Uploading… {megabytes(progress.done)} of {megabytes(progress.total)}. Keep this page open.
            </small>
          </div>
        )}
        <Status error={error} info="" />
        <div className="row" style={{ marginTop: '0.8rem' }}>
          <button type="submit" className="small" disabled={busy}>
            {busy ? 'Sending…' : 'Send for review'}
          </button>
          <button type="button" className="secondary small" disabled={busy} onClick={() => setForm(null)}>
            Cancel
          </button>
        </div>
      </form>
    )
  }

  return (
    <>
      {failed && (
        <p className="notice error" role="alert">
          {failed}
        </p>
      )}
      <Status error={error} info={info} />
      {uploads && uploads.length === 0 && (
        <p className="empty">You haven’t sent a game yet. Made one that runs in a browser? Put it on the Arcade.</p>
      )}
      {uploads && uploads.length > 0 && (
        <ul className="list">
          {uploads.map((upload) => {
            const game = games.find((g) => g.slug === upload.slug)
            const down = upload.status === 'live' && game && game.status !== 'live'
            const [label, badge] = down ? ['Taken down', 'badge neutral'] : STATUS[upload.status]
            return (
              <li key={upload.id} style={{ flexWrap: 'wrap' }}>
                <div className="item-text">
                  <strong>
                    {upload.name} <span className={badge}>{label}</span>
                  </strong>
                  <span className="muted" style={{ overflowWrap: 'anywhere' }}>
                    {number.format(upload.files)} files · {megabytes(upload.bytes)} · sent{' '}
                    {(upload.submitted_at ?? upload.created_at).slice(0, 10)}
                    {upload.status === 'live' && game && ` · ${number.format(game.plays)} plays`}
                  </span>
                  {upload.status === 'live' && !down && (
                    <a href={`${ARCADE_SITE}/game/${upload.slug}`} target="_blank" rel="noopener">
                      arcade.monteworks.com/game/{upload.slug}
                    </a>
                  )}
                  {upload.note && <span>Reviewer’s note: {upload.note}</span>}
                </div>
                <span className="row">
                  {upload.status === 'pending' && (
                    <>
                      <button type="button" className="secondary small" onClick={() => setTrying(trying === upload.id ? '' : upload.id)}>
                        {trying === upload.id ? 'Close' : 'Try it'}
                      </button>
                      <button type="button" className="secondary small" disabled={busy} onClick={() => withdraw(upload)}>
                        Take back
                      </button>
                    </>
                  )}
                  {upload.status === 'live' && (
                    <button type="button" className="secondary small" onClick={() => open(upload)}>
                      New version
                    </button>
                  )}
                  {upload.status === 'rejected' && (
                    <button type="button" className="secondary small" onClick={() => open(upload)}>
                      Fix and send again
                    </button>
                  )}
                </span>
                {trying === upload.id && (
                  <div className="game-frame">
                    <iframe
                      title={upload.name}
                      src={`${ARCADE_GAMES_HOST}/${upload.id}/`}
                      sandbox={GAME_SANDBOX}
                      allow="autoplay; fullscreen"
                    />
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div style={{ marginTop: '1rem' }}>
        <button type="button" className="small" onClick={() => open(null)}>
          Upload a game
        </button>
      </div>
    </>
  )
}
