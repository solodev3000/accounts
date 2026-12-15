'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import { ArcadeGames } from './arcade'
import { ArcadeUploads } from './arcade-uploads'
import { ProfileReports, takeDown } from './profile-reports'
import { Avatar } from '@/app/ui/avatar'
import { PROFILE_BAN_PRODUCT } from '@/lib/profile'

type Named = { id: string; name: string }

type Appeal = {
  id: number
  user_id: string
  username: string | null
  display_name: string | null
  product_id: string
  message: string
  created_at: string
  banned_until: string | null
  ban_reason: string | null
  ban_note: string | null
}

type LogEntry = {
  id: number
  action: string
  product_id: string | null
  detail: Record<string, unknown>
  created_at: string
  admin_name: string | null
  target_name: string | null
  target_user: string | null
}

export type Overview = {
  accounts: number
  guests: number
  online: number
  bans: number
  backup: { finished_at: string | null; stale: boolean; hours_ago?: number; tables?: number; rows?: number; accounts?: number }
  appeals: Appeal[]
  log: LogEntry[]
  profile_reports: number
}

type Found = {
  id: string
  username: string | null
  display_name: string | null
  email: string | null
  is_guest: boolean
  created_at: string
  last_seen_at: string | null
}

type Player = {
  account: { id: string; email: string | null; is_guest: boolean; created_at: string; last_sign_in_at: string | null }
  profile: { username: string | null; display_name: string | null; is_public: boolean; last_seen_at: string | null; current_product: string | null } | null
  sign_in_methods: string[]
  platform_links: { platform: string; platform_user_id: string }[]
  sessions: number
  wallets: { currency_id: string; balance: number }[]
  ledger: { id: number; currency_id: string; delta: number; balance_after: number; reason: string; created_at: string }[]
  owned: { sku_id: string; source: string; granted_at: string }[]
  games: {
    product_id: string
    first_played_at: string | null
    player_number: number | null
    banned: boolean
    banned_until: string | null
    ban_reason: string | null
    ban_note: string | null
  }[]
  appeals: { id: number; product_id: string; message: string; status: string; answer: string | null; created_at: string }[]
  social: {
    visibility: 'private' | 'friends' | 'link'
    avatar_url: string | null
    bio: string
    posts: number
    comments: number
    open_reports: number
    ban: { banned_at: string; banned_until: string; reason: string | null; note: string | null } | null
  } | null
}

type Props = { overview: Overview; products: Named[]; currencies: Named[]; skus: Named[] }

const number = new Intl.NumberFormat('en-US')

// Names raised by the admin functions (see supabase/migrations, admin and ban_reasons_and_appeals).
const PROBLEMS: Record<string, string> = {
  not_admin: 'This account is not an admin. Sign in again.',
  bad_ban: 'Check the ban: 1 to 1,080 hours, a reason up to 200 characters, a note up to 1,000.',
  ban_too_long: 'A ban can last 45 days (1,080 hours) at most.',
  bad_appeal: 'The answer can be up to 1,000 characters.',
  no_open_appeal: 'That appeal has already been answered.',
  bad_remove: 'There is nothing to remove there.',
  bad_grant: 'Check the grant: an amount other than 0 (up to 1,000,000) and a reason up to 80 characters.',
  insufficient_funds: 'The player does not have that much to take.',
  unknown_sku: 'There is no such item.',
  already_owned: 'The player already owns that.',
}

function problem(error: { message?: string | null } | null): string {
  return (error?.message && PROBLEMS[error.message]) || 'Something went wrong. Try again.'
}

const VISIBILITY_LABEL = { private: 'only them', friends: 'friends', link: 'anyone with the link' } as const

// "2026-12-12 06:28 UTC": the same on the server and in the browser.
function when(at: string | null): string {
  return at ? `${at.slice(0, 16).replace('T', ' ')} UTC` : 'never'
}

function Card({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h2>{title}</h2>
        {text && <p className="muted">{text}</p>}
      </header>
      {children}
    </section>
  )
}

function nameOf(list: Named[], id: string): string {
  return list.find((item) => item.id === id)?.name ?? id
}

function AppealRow({ appeal, products }: { appeal: Appeal; products: Named[] }) {
  const supabase = createClient()
  const [answer, setAnswer] = useState('')
  const { busy, error, info, run } = useRun()

  function decide(accept: boolean) {
    run(
      async () => {
        const { error } = await supabase.rpc('admin_answer_appeal', {
          p_appeal: appeal.id,
          p_accept: accept,
          p_answer: answer,
        })
        if (error) return problem(error)
      },
      accept ? 'Accepted: the ban is lifted.' : 'Refused.',
    )
  }

  return (
    <li style={{ display: 'block' }}>
      <div className="item-text">
        <span>
          {appeal.display_name || appeal.username || appeal.user_id} · {nameOf(products, appeal.product_id)}
        </span>
        <span className="muted">
          Sent {when(appeal.created_at)} · Banned until {when(appeal.banned_until)} ·{' '}
          {appeal.ban_reason ? `Reason: ${appeal.ban_reason}` : 'No reason given'}
          {appeal.ban_note ? ` · Note: ${appeal.ban_note}` : ''}
        </span>
      </div>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{appeal.message}</p>
      <label>
        Answer (the player sees it)
        <textarea rows={2} maxLength={1000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
      </label>
      <div className="row" style={{ marginTop: '0.6rem' }}>
        <button type="button" className="small" disabled={busy} onClick={() => decide(true)}>
          Accept and lift the ban
        </button>
        <button type="button" className="secondary small" disabled={busy} onClick={() => decide(false)}>
          Refuse
        </button>
      </div>
      <Status error={error} info={info} />
    </li>
  )
}

function PlayerPanel({
  player,
  reload,
  products,
  currencies,
  skus,
}: {
  player: Player
  reload: () => void
  products: Named[]
  currencies: Named[]
  skus: Named[]
}) {
  const supabase = createClient()
  const id = player.account.id
  const { busy, error, info, run } = useRun()
  const [banProduct, setBanProduct] = useState(products[0]?.id ?? '')
  const [hours, setHours] = useState('72')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [currency, setCurrency] = useState(currencies[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [why, setWhy] = useState('')
  const [sku, setSku] = useState(skus[0]?.id ?? '')

  function act(task: () => PromiseLike<{ error: { message?: string | null } | null }>, done: string) {
    run(async () => {
      const { error } = await task()
      if (error) return problem(error)
      reload()
    }, done)
  }

  function onBan(event: FormEvent) {
    event.preventDefault()
    act(
      () =>
        supabase.rpc('admin_set_ban', {
          p_user: id,
          p_product: banProduct,
          p_banned: true,
          p_hours: Number(hours) || 72,
          p_reason: reason,
          p_note: note,
        }),
      'Banned.',
    )
  }

  function unban(product: string) {
    act(() => supabase.rpc('admin_set_ban', { p_user: id, p_product: product, p_banned: false }), 'Ban lifted.')
  }

  function onGrant(event: FormEvent) {
    event.preventDefault()
    act(
      () =>
        supabase.rpc('admin_grant_currency', {
          p_user: id,
          p_currency: currency,
          p_amount: Math.trunc(Number(amount)) || 0,
          p_reason: why,
        }),
      'Done.',
    )
  }

  function onItem(event: FormEvent) {
    event.preventDefault()
    act(() => supabase.rpc('admin_grant_item', { p_user: id, p_sku: sku }), 'Item given.')
  }

  function remove(kind: 'picture' | 'bio' | 'name') {
    run(async () => {
      const problem = await takeDown(supabase, id, kind, null)
      if (problem) return problem
      reload()
    }, 'Removed.')
  }

  const name = player.profile?.display_name || player.profile?.username || 'Player'
  const social = player.social
  return (
    <>
      <h3 className="subhead">{name}</h3>
      <ul className="list">
        <li>
          <span>Account</span>
          <span className="muted" style={{ overflowWrap: 'anywhere' }}>
            {player.account.is_guest ? 'Guest' : (player.account.email ?? 'No email')} · {id}
          </span>
        </li>
        <li>
          <span>Username</span>
          <span className="muted">
            {player.profile?.username ? (
              social && social.visibility !== 'private' ? (
                <a href={`/u/${player.profile.username}`}>@{player.profile.username}</a>
              ) : (
                `@${player.profile.username}`
              )
            ) : (
              'None'
            )}
            {social ? ` · page: ${VISIBILITY_LABEL[social.visibility]}` : ''}
          </span>
        </li>
        <li>
          <span>Created / last sign-in / last seen</span>
          <span className="muted">
            {when(player.account.created_at)} / {when(player.account.last_sign_in_at)} /{' '}
            {when(player.profile?.last_seen_at ?? null)}
          </span>
        </li>
        <li>
          <span>Sign-in methods</span>
          <span className="muted">
            {[...player.sign_in_methods, ...player.platform_links.map((link) => link.platform)].join(', ') || 'None'} ·{' '}
            {player.sessions} signed-in {player.sessions === 1 ? 'device' : 'devices'}
          </span>
        </li>
        <li>
          <span>Wallet</span>
          <span className="muted">
            {player.wallets.map((w) => `${number.format(w.balance)} ${nameOf(currencies, w.currency_id)}`).join(', ') ||
              'Empty'}
          </span>
        </li>
        <li>
          <span>Owned</span>
          <span className="muted">{player.owned.map((o) => nameOf(skus, o.sku_id)).join(', ') || 'Nothing'}</span>
        </li>
      </ul>

      {social && (
        <>
          <h3 className="subhead">Page</h3>
          <ul className="list">
            <li>
              <div className="item">
                <Avatar name={name} seed={id} url={social.avatar_url} />
                <div className="item-text">
                  <span style={{ whiteSpace: 'pre-line' }}>{social.bio || 'No bio'}</span>
                  <span className="muted">
                    {social.posts} posts · {social.comments} comments · {social.open_reports} open reports
                  </span>
                </div>
              </div>
              <span className="row">
                {social.avatar_url && (
                  <button type="button" className="secondary small" disabled={busy} onClick={() => remove('picture')}>
                    Remove picture
                  </button>
                )}
                {social.bio && (
                  <button type="button" className="secondary small" disabled={busy} onClick={() => remove('bio')}>
                    Clear bio
                  </button>
                )}
                {(player.profile?.username || player.profile?.display_name) && (
                  <button type="button" className="secondary small" disabled={busy} onClick={() => remove('name')}>
                    Clear names
                  </button>
                )}
              </span>
            </li>
            {social.ban && (
              <li>
                <div className="item-text">
                  <span>
                    <span className="badge neutral">Banned from posting</span>
                  </span>
                  <span className="muted">
                    Until {when(social.ban.banned_until)} · {social.ban.reason ?? 'No reason'}
                    {social.ban.note ? ` · Note: ${social.ban.note}` : ''}
                  </span>
                </div>
                <button type="button" className="secondary small" disabled={busy} onClick={() => unban(PROFILE_BAN_PRODUCT)}>
                  Lift ban
                </button>
              </li>
            )}
          </ul>
        </>
      )}

      <h3 className="subhead">Games</h3>
      <ul className="list">
        {player.games.map((game) => (
          <li key={game.product_id}>
            <div className="item-text">
              <span>
                {nameOf(products, game.product_id)}
                {game.banned && (
                  <>
                    {' '}
                    <span className="badge neutral">Banned</span>
                  </>
                )}
              </span>
              <span className="muted">
                {game.first_played_at ? `First played ${when(game.first_played_at)}` : 'Never played'}
                {game.player_number ? ` · Player number ${game.player_number}` : ''}
                {game.banned
                  ? ` · Until ${when(game.banned_until)} · ${game.ban_reason ?? 'No reason'}${game.ban_note ? ` · Note: ${game.ban_note}` : ''}`
                  : ''}
              </span>
            </div>
            {game.banned && (
              <button type="button" className="secondary small" disabled={busy} onClick={() => unban(game.product_id)}>
                Lift ban
              </button>
            )}
          </li>
        ))}
      </ul>

      <h3 className="subhead">Ban</h3>
      <form onSubmit={onBan}>
        <div className="field-grid">
          <label>
            From
            <select value={banProduct} onChange={(e) => setBanProduct(e.target.value)}>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Length
            <select value={hours} onChange={(e) => setHours(e.target.value)}>
              <option value="6">6 hours</option>
              <option value="24">1 day</option>
              <option value="72">3 days</option>
              <option value="168">7 days</option>
              <option value="336">14 days</option>
              <option value="720">30 days</option>
              <option value="1080">45 days (the most)</option>
            </select>
          </label>
          <label>
            Reason (the player sees it)
            <input maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label>
            Private note
            <input maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        <div>
          <button type="submit" className="danger small" disabled={busy || !banProduct}>
            Ban
          </button>
        </div>
      </form>

      <h3 className="subhead">Currency</h3>
      <form onSubmit={onGrant}>
        <div className="field-grid">
          <label>
            Currency
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {currencies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Amount (negative takes away)
            <input inputMode="numeric" required value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label>
            Reason (the player sees it)
            <input maxLength={80} required value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
        </div>
        <div>
          <button type="submit" className="small" disabled={busy || !currency}>
            Apply
          </button>
        </div>
      </form>

      {skus.length > 0 && (
        <>
          <h3 className="subhead">Give an item</h3>
          <form onSubmit={onItem} className="inline-form">
            <label>
              Item
              <select value={sku} onChange={(e) => setSku(e.target.value)}>
                {skus.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="small" disabled={busy}>
              Give
            </button>
          </form>
        </>
      )}
      <Status error={error} info={info} />

      {player.ledger.length > 0 && (
        <>
          <h3 className="subhead">Recent wallet activity</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Currency</th>
                  <th className="num">Change</th>
                  <th className="num">Balance</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {player.ledger.map((row) => (
                  <tr key={row.id}>
                    <td>{row.created_at.slice(0, 16).replace('T', ' ')}</td>
                    <td>{nameOf(currencies, row.currency_id)}</td>
                    <td className={row.delta > 0 ? 'num gain' : 'num loss'}>
                      {row.delta > 0 ? '+' : ''}
                      {number.format(row.delta)}
                    </td>
                    <td className="num">{number.format(row.balance_after)}</td>
                    <td>{row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {player.appeals.length > 0 && (
        <>
          <h3 className="subhead">Appeals</h3>
          <ul className="list">
            {player.appeals.map((appeal) => (
              <li key={appeal.id}>
                <div className="item-text">
                  <span>
                    {nameOf(products, appeal.product_id)} · {appeal.status}
                  </span>
                  <span className="muted" style={{ overflowWrap: 'anywhere' }}>
                    {when(appeal.created_at)} · {appeal.message}
                    {appeal.answer ? ` · Answer: ${appeal.answer}` : ''}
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

function Players({ products, currencies, skus }: { products: Named[]; currencies: Named[]; skus: Named[] }) {
  const supabase = createClient()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found[] | null>(null)
  const [player, setPlayer] = useState<Player | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')

  async function onSearch(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setFailed('')
    setPlayer(null)
    const { data, error } = await supabase.rpc('admin_find', { p_query: query })
    setBusy(false)
    if (error) return setFailed(problem(error))
    setFound((data ?? []) as Found[])
  }

  async function open(id: string) {
    setFailed('')
    const { data, error } = await supabase.rpc('admin_player', { p_user: id })
    if (error || !data) return setFailed(error ? problem(error) : 'That account is gone.')
    setPlayer(data as Player)
  }

  return (
    <>
      <form onSubmit={onSearch} className="inline-form">
        <label>
          Username, email, account id or player number
          <input autoComplete="off" minLength={2} required value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button type="submit" disabled={busy}>
          Search
        </button>
      </form>
      {failed && (
        <p className="notice error" role="alert">
          {failed}
        </p>
      )}

      {found && !player && (
        <>
          {found.length === 0 ? (
            <p className="empty" style={{ marginTop: '1rem' }}>
              Nobody matches. Usernames and emails match from their start.
            </p>
          ) : (
            <ul className="list" style={{ marginTop: '1rem' }}>
              {found.map((row) => (
                <li key={row.id}>
                  <div className="item-text">
                    <span>{row.display_name || row.username || (row.is_guest ? 'Guest' : 'Player')}</span>
                    <span className="muted" style={{ overflowWrap: 'anywhere' }}>
                      {row.username ? `@${row.username} · ` : ''}
                      {row.is_guest ? 'Guest' : (row.email ?? 'No email')} · Last seen {when(row.last_seen_at)}
                    </span>
                  </div>
                  <button type="button" className="secondary small" onClick={() => open(row.id)}>
                    Open
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {player && (
        <>
          <div style={{ marginTop: '1rem' }}>
            <button type="button" className="link" onClick={() => setPlayer(null)}>
              Back to results
            </button>
          </div>
          <PlayerPanel
            key={player.account.id}
            player={player}
            reload={() => open(player.account.id)}
            products={products}
            currencies={currencies}
            skus={skus}
          />
        </>
      )}
    </>
  )
}

function logLine(entry: LogEntry, products: Named[]): string {
  const who = entry.target_name ? `@${entry.target_name}` : (entry.target_user ?? 'someone')
  const where = entry.product_id ? ` in ${nameOf(products, entry.product_id)}` : ''
  const detail = entry.detail
  switch (entry.action) {
    case 'ban':
      return `banned ${who}${where} for ${detail.hours} hours${detail.reason ? `: ${detail.reason}` : ''}`
    case 'unban':
      return `lifted the ban on ${who}${where}`
    case 'appeal_accepted':
      return `accepted ${who}'s appeal${where}`
    case 'appeal_refused':
      return `refused ${who}'s appeal${where}`
    case 'grant_currency':
      return `changed ${who}'s ${detail.currency} by ${detail.amount}: ${detail.reason}`
    case 'grant_item':
      return `gave ${who} ${detail.sku}`
    case 'arcade_game_add':
      return `added the Arcade game ${detail.slug} (${detail.status})`
    case 'arcade_game_edit':
      return `changed the Arcade game ${detail.slug} (${detail.status})`
    case 'arcade_upload_approve':
      return `approved ${who}'s Arcade game ${detail.slug}`
    case 'arcade_upload_reject':
      return `sent back ${who}'s Arcade game ${detail.slug}`
    case 'profile_remove':
      return `took down ${who}'s ${detail.kind}${detail.content ? `: ${String(detail.content).slice(0, 80)}` : ''}`
    case 'profile_report_dismissed':
      return `dismissed a report about ${who}`
    default:
      return `${entry.action} ${who}`
  }
}

export function AdminConsole({ overview, products, currencies, skus }: Props) {
  const backup = overview.backup
  return (
    <>
      <section className="hero">
        <div className="hero-text">
          <h1>Admin</h1>
          <p className="muted">
            {number.format(overview.accounts)} accounts · {number.format(overview.guests)} guests ·{' '}
            {number.format(overview.online)} online · {number.format(overview.bans)} banned
          </p>
        </div>
      </section>

      <Card title="Backups" text="The nightly copy taken on your PC at 4:30 am, while you are signed in to Windows.">
        {backup.finished_at ? (
          <p className={backup.stale ? 'notice error' : 'notice ok'} style={{ margin: 0 }}>
            Last backup {when(backup.finished_at)}, {backup.hours_ago} hours ago ({backup.tables} tables,{' '}
            {number.format(backup.rows ?? 0)} rows, {backup.accounts} accounts).
            {backup.stale ? ' That is over two days old.' : ''}
          </p>
        ) : (
          <p className="notice error" style={{ margin: 0 }}>
            No backup has been recorded yet.
          </p>
        )}
      </Card>

      <Card title="Appeals" text="Banned players asking for another look. Accepting lifts the ban.">
        {overview.appeals.length === 0 ? (
          <p className="empty">No open appeals.</p>
        ) : (
          <ul className="list">
            {overview.appeals.map((appeal) => (
              <AppealRow key={appeal.id} appeal={appeal} products={products} />
            ))}
          </ul>
        )}
      </Card>

      <Card
        title={overview.profile_reports > 0 ? `Player reports (${overview.profile_reports})` : 'Player reports'}
        text="What players reported on each other's pages. Pictures, bios and posts show without waiting, so check here."
      >
        <ProfileReports />
      </Card>

      <Card title="Players" text="Look someone up to see their account, ban them, or fix their wallet.">
        <Players products={products} currencies={currencies} skus={skus} />
      </Card>

      <Card title="Arcade uploads" text="Games other people sent in. Nothing is public until you approve it here.">
        <ArcadeUploads />
      </Card>

      <Card title="Arcade games" text="The games on arcade.monteworks.com. A game shows there once it is Live.">
        <ArcadeGames />
      </Card>

      <Card title="Log" text="The last 50 things admins changed.">
        {overview.log.length === 0 ? (
          <p className="empty">Nothing yet.</p>
        ) : (
          <ul className="list">
            {overview.log.map((entry) => (
              <li key={entry.id}>
                <span style={{ overflowWrap: 'anywhere' }}>
                  {entry.admin_name ?? 'An admin'} {logLine(entry, products)}
                </span>
                <span className="muted">{when(entry.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}
