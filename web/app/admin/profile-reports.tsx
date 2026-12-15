'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import { Avatar } from '@/app/ui/avatar'
import {
  PICTURE_BUCKET,
  PROFILE_BAN_PRODUCT,
  REPORT_KINDS,
  REPORT_REASONS,
  postedAt,
  shownName,
  type ReportKind,
} from '@/lib/profile'

// What players reported on each other's pages (pictures, bios, names, posts, comments), oldest
// first, and the newest pictures to skim, since pictures show without waiting for a look. Taking
// something down closes the reports about it; a posting ban stops the player putting anything new
// up for a while. Every function checks the admins list.

type Report = {
  id: number
  target: string
  username: string | null
  display_name: string | null
  kind: ReportKind
  item: number | null
  content: string
  current: string | null
  reason: string
  detail: string
  reporter: string | null
  created_at: string
  banned_until: string | null
}
type Picture = { user_id: string; username: string | null; display_name: string | null; avatar_url: string; set_at: string | null }

type Client = ReturnType<typeof createClient>

const reasonLabel = (id: string) => REPORT_REASONS.find((r) => r.id === id)?.label ?? id

// "2026-12-12 06:28 UTC"
function when(at: string | null): string {
  return at ? `${at.slice(0, 16).replace('T', ' ')} UTC` : 'never'
}

// Removes a player's picture files. The database has already taken the picture off their profile.
export async function removePictureFiles(supabase: Client, userId: string): Promise<boolean> {
  const bucket = supabase.storage.from(PICTURE_BUCKET)
  const { data, error } = await bucket.list(userId, { limit: 20 })
  if (error) return false
  if (!data || data.length === 0) return true
  const { error: removeError } = await bucket.remove(data.map((file) => `${userId}/${file.name}`))
  return !removeError
}

// Takes something off a player's page, files included.
export async function takeDown(supabase: Client, userId: string, kind: ReportKind, item: number | null): Promise<string | void> {
  const { error } = await supabase.rpc('admin_profile_remove', { p_user: userId, p_kind: kind, p_item: item })
  if (error) return error.message === 'not_admin' ? 'This account is not an admin. Sign in again.' : 'That did not go through. Try again.'
  if (kind === 'picture' && !(await removePictureFiles(supabase, userId))) {
    return 'The picture is off their profile, but its file could not be removed. Try again.'
  }
}

function Shown({ kind, text }: { kind: ReportKind; text: string }) {
  if (kind === 'picture') {
    return <img src={text} alt="Reported picture" width={96} height={96} style={{ borderRadius: '50%' }} referrerPolicy="no-referrer" />
  }
  return <p style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere', margin: '0.4rem 0' }}>{text}</p>
}

function ReportRow({ report, reload }: { report: Report; reload: () => void }) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const [hours, setHours] = useState('72')
  const name = shownName(report.display_name, report.username)

  function act(task: () => Promise<string | void>, done: string) {
    run(async () => {
      const problem = await task()
      if (problem) return problem
      reload()
    }, done)
  }

  const dismiss = () =>
    act(async () => {
      const { error } = await supabase.rpc('admin_profile_report_close', { p_report: report.id })
      if (error) return 'That report was already dealt with.'
    }, 'Dismissed.')

  const ban = () =>
    act(async () => {
      const { error } = await supabase.rpc('admin_set_ban', {
        p_user: report.target,
        p_product: PROFILE_BAN_PRODUCT,
        p_banned: true,
        p_hours: Number(hours),
        p_reason: `${reasonLabel(report.reason)} (${REPORT_KINDS[report.kind].toLowerCase()})`,
        p_note: report.detail ? `Report ${report.id}: ${report.detail}` : `Report ${report.id}`,
      })
      if (error) return 'Could not ban. Try again.'
    }, 'Banned from posting.')

  const changed = report.current !== null && report.current !== report.content
  return (
    <li style={{ display: 'block' }}>
      <div className="item-text">
        <span>
          {report.username ? (
            <a className="name-link" href={`/u/${report.username}`}>
              {name}
            </a>
          ) : (
            name
          )}{' '}
          · {REPORT_KINDS[report.kind]} · {reasonLabel(report.reason)}
        </span>
        <span className="muted">
          Reported {when(report.created_at)} by {report.reporter ? `@${report.reporter}` : 'a deleted account'}
          {report.detail ? ` · “${report.detail}”` : ''}
          {report.banned_until ? ` · Banned from posting until ${when(report.banned_until)}` : ''}
        </span>
      </div>
      <Shown kind={report.kind} text={report.content} />
      {report.current === null && <p className="muted small-text">Already gone.</p>}
      {changed && (
        <>
          <p className="muted small-text" style={{ margin: 0 }}>
            Now:
          </p>
          <Shown kind={report.kind} text={report.current as string} />
        </>
      )}
      <div className="row" style={{ marginTop: '0.4rem' }}>
        {report.current !== null && (
          <button
            type="button"
            className="danger small"
            disabled={busy}
            onClick={() => act(() => takeDown(supabase, report.target, report.kind, report.item), 'Taken down.')}
          >
            Take it down
          </button>
        )}
        <button type="button" className="secondary small" disabled={busy} onClick={dismiss}>
          Dismiss
        </button>
        <select value={hours} onChange={(e) => setHours(e.target.value)} style={{ width: 'auto', minHeight: '2.1rem' }}>
          <option value="24">1 day</option>
          <option value="72">3 days</option>
          <option value="168">7 days</option>
          <option value="336">14 days</option>
          <option value="1080">45 days (the most)</option>
        </select>
        <button type="button" className="secondary small" disabled={busy} onClick={ban}>
          Ban from posting
        </button>
      </div>
      <Status error={error} info={info} />
    </li>
  )
}

export function ProfileReports() {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const [reports, setReports] = useState<Report[] | null>(null)
  const [pictures, setPictures] = useState<Picture[]>([])
  const [failed, setFailed] = useState('')

  async function load() {
    const { data, error } = await supabase.rpc('admin_profile_reports')
    if (error || !data) return setFailed('Could not load the reports.')
    setFailed('')
    const both = data as { reports: Report[]; pictures: Picture[] }
    setReports(both.reports)
    setPictures(both.pictures)
  }

  useEffect(() => {
    load()
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function removePicture(picture: Picture) {
    if (!window.confirm(`Remove ${shownName(picture.display_name, picture.username)}'s picture?`)) return
    run(async () => {
      const problem = await takeDown(supabase, picture.user_id, 'picture', null)
      if (problem) return problem
      await load()
    }, 'Picture removed.')
  }

  if (failed) {
    return (
      <p className="notice error" role="alert" style={{ margin: 0 }}>
        {failed}
      </p>
    )
  }
  if (reports === null) return <p className="empty">Loading…</p>

  return (
    <>
      {reports.length === 0 ? (
        <p className="empty">No open reports.</p>
      ) : (
        <ul className="list">
          {reports.map((report) => (
            <ReportRow key={report.id} report={report} reload={load} />
          ))}
        </ul>
      )}

      <h3 className="subhead">Newest pictures</h3>
      {pictures.length === 0 ? (
        <p className="empty">Nobody has a picture yet.</p>
      ) : (
        <div className="admin-picture-grid">
          {pictures.map((picture) => {
            const name = shownName(picture.display_name, picture.username)
            return (
              <div key={picture.user_id}>
                <Avatar name={name} seed={picture.user_id} url={picture.avatar_url} large />
                <span>{name}</span>
                <span className="muted">{picture.set_at ? postedAt(picture.set_at) : ''}</span>
                <button type="button" className="link quiet" disabled={busy} onClick={() => removePicture(picture)}>
                  Remove
                </button>
              </div>
            )
          })}
        </div>
      )}
      <Status error={error} info={info} />
    </>
  )
}
