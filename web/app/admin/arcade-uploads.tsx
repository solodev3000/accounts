'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import { ARCADE_SITE, GAME_SANDBOX, megabytes } from '@/lib/arcade'

// Games other people sent to the Arcade (accounts.monteworks.com/games), waiting for a look, and what players
// reported. A game is tried here in a frame that gives it nothing of this page: it runs from the games server's
// own address, with scripts only. Approve makes it live (or swaps in its new version); Send back tells its maker
// why. Every function checks the admins list.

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
  poster: string
  status: string
  files: number
  bytes: number
  note: string
  submitted_at: string | null
  reviewed_at: string | null
  maker: string
  username: string | null
  is_new: boolean
  host: string
}
type Report = { id: number; slug: string; name: string; reason: string; detail: string; created_at: string }

const REASONS: Record<string, string> = {
  broken: 'Doesn’t work',
  offensive: 'Offensive',
  stolen: 'Copied from someone',
  harmful: 'Tries to trick or harm',
  other: 'Something else',
}
const DONE: Record<string, string> = { live: 'Approved', rejected: 'Sent back', replaced: 'Approved, since replaced' }
const number = new Intl.NumberFormat('en-US')

export function ArcadeUploads() {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const [uploads, setUploads] = useState<Upload[] | null>(null)
  const [reports, setReports] = useState<Report[]>([])
  const [failed, setFailed] = useState('')
  const [open, setOpen] = useState('')
  const [note, setNote] = useState('')

  async function load() {
    const [list, told] = await Promise.all([supabase.rpc('admin_arcade_uploads'), supabase.rpc('admin_arcade_reports')])
    if (list.error || told.error) return setFailed('Could not load the uploads.')
    setFailed('')
    setUploads((list.data ?? []) as Upload[])
    setReports((told.data ?? []) as Report[])
  }

  useEffect(() => {
    load()
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function review(upload: Upload, approve: boolean) {
    run(async () => {
      if (!approve && !note.trim()) return 'Write a line for the maker saying what to fix.'
      const { error: problem } = await supabase.rpc('admin_arcade_upload_review', {
        p_upload: upload.id,
        p_approve: approve,
        p_note: note.trim(),
      })
      if (problem) return 'That did not go through. It may have been taken back or reviewed already.'
      setOpen('')
      setNote('')
      await load()
    }, approve ? `${upload.name} is live on the Arcade.` : `${upload.name} was sent back.`)
  }

  function close(report: Report) {
    run(async () => {
      const { error: problem } = await supabase.rpc('admin_arcade_report_close', { p_id: report.id })
      if (problem) return 'The report could not be closed.'
      await load()
    }, 'Report closed.')
  }

  const waiting = (uploads ?? []).filter((upload) => upload.status === 'pending')
  const reviewed = (uploads ?? []).filter((upload) => upload.status !== 'pending')

  return (
    <>
      {failed && (
        <p className="notice error" role="alert">
          {failed}
        </p>
      )}
      <Status error={error} info={info} />

      <h3 className="subhead">Waiting for you ({waiting.length})</h3>
      {uploads && waiting.length === 0 && <p className="empty">Nothing is waiting.</p>}
      {waiting.length > 0 && (
        <ul className="list">
          {waiting.map((upload) => (
            <li key={upload.id}>
              <div className="item-text">
                <strong>
                  {upload.name} <span className="badge neutral">{upload.is_new ? 'New game' : 'New version'}</span>
                </strong>
                <span className="muted" style={{ overflowWrap: 'anywhere' }}>
                  by {upload.maker}
                  {upload.username ? ` (@${upload.username})` : ''} · {upload.category} · {number.format(upload.files)} files ·{' '}
                  {megabytes(upload.bytes)} · sent {(upload.submitted_at ?? '').slice(0, 10)}
                </span>
              </div>
              <button
                type="button"
                className="secondary small"
                onClick={() => {
                  setOpen(open === upload.id ? '' : upload.id)
                  setNote('')
                }}
              >
                {open === upload.id ? 'Close' : 'Review'}
              </button>
              {open === upload.id && (
                <div style={{ flexBasis: '100%' }}>
                  <div className="game-frame">
                    <iframe title={upload.name} src={`${upload.host}/${upload.id}/`} sandbox={GAME_SANDBOX} allow="autoplay; fullscreen" />
                  </div>
                  <p style={{ margin: '0.8rem 0 0.3rem' }}>{upload.blurb}</p>
                  {upload.how_to.length > 0 && (
                    <ul className="rules">
                      {upload.how_to.map((line, index) => (
                        <li key={index}>{line}</li>
                      ))}
                    </ul>
                  )}
                  <p className="muted">
                    {[upload.players, upload.phones ? 'Says it works on phones' : 'Computer only', ...upload.tags].join(' · ')}
                  </p>
                  {upload.poster && (
                    // its card's picture (a waiting game's files only show inside a page, not from a link)
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`${upload.host}/${upload.id}/${upload.poster}`}
                      alt="The picture for its card"
                      style={{ display: 'block', width: '16rem', maxWidth: '100%', aspectRatio: '16 / 9', objectFit: 'cover', borderRadius: 'var(--radius)', margin: '0 0 0.8rem' }}
                    />
                  )}
                  <label>
                    A note for the maker (needed to send it back)
                    <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <div className="row" style={{ marginTop: '0.6rem' }}>
                    <button type="button" className="small" disabled={busy} onClick={() => review(upload, true)}>
                      Approve: put it live
                    </button>
                    <button type="button" className="secondary small" disabled={busy} onClick={() => review(upload, false)}>
                      Send back
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3 className="subhead">Reports from players ({reports.length})</h3>
      {uploads && reports.length === 0 && <p className="empty">No open reports.</p>}
      {reports.length > 0 && (
        <ul className="list">
          {reports.map((report) => (
            <li key={report.id}>
              <div className="item-text">
                <strong>
                  <a href={`${ARCADE_SITE}/game/${report.slug}`} target="_blank" rel="noopener">
                    {report.name}
                  </a>{' '}
                  <span className="badge neutral">{REASONS[report.reason] ?? report.reason}</span>
                </strong>
                {report.detail && <span style={{ overflowWrap: 'anywhere' }}>{report.detail}</span>}
                <span className="muted">{report.created_at.slice(0, 10)}</span>
              </div>
              <button type="button" className="secondary small" disabled={busy} onClick={() => close(report)}>
                Done
              </button>
            </li>
          ))}
        </ul>
      )}

      {reviewed.length > 0 && (
        <>
          <h3 className="subhead">Reviewed lately</h3>
          <ul className="list">
            {reviewed.map((upload) => (
              <li key={upload.id}>
                <div className="item-text">
                  <strong>{upload.name}</strong>
                  <span className="muted">
                    {DONE[upload.status] ?? upload.status} · by {upload.maker} · {(upload.reviewed_at ?? '').slice(0, 10)}
                    {upload.note ? ` · “${upload.note}”` : ''}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
