'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'

// The Monteworks Arcade's games (arcade.monteworks.com): the list, and the form that adds a game or
// changes one. The Arcade's pages read the catalogue (arcade_games) and show whatever is Live;
// nothing about a game is typed into the website itself. Both functions check the admins list.

type Game = {
  slug: string
  name: string
  blurb: string
  how_to: string[]
  category: string
  tags: string[]
  poster_url: string
  clip_url: string
  play_url: string
  opens_elsewhere: boolean
  colour: string
  phones: boolean
  players: string
  score_board: string
  best_key: string
  status: string
  featured: boolean
  plays: number
}

type Category = { id: string; name: string }

const BLANK: Game = {
  slug: '',
  name: '',
  blurb: '',
  how_to: [],
  category: 'arcade',
  tags: [],
  poster_url: '',
  clip_url: '',
  play_url: '',
  opens_elsewhere: false,
  colour: '',
  phones: true,
  players: '1 player',
  score_board: '',
  best_key: '',
  status: 'draft',
  featured: false,
  plays: 0,
}

const STATUSES: [string, string][] = [
  ['draft', 'Draft (only you see it)'],
  ['live', 'Live (on the Arcade)'],
  ['hidden', 'Hidden (taken down)'],
]

const number = new Intl.NumberFormat('en-US')

// "Neon Pinball" -> "neon-pinball": the game's name in its address.
function slugOf(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

export function ArcadeGames() {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()
  const [games, setGames] = useState<Game[] | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [failed, setFailed] = useState('')
  const [form, setForm] = useState<Game | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [howTo, setHowTo] = useState('')
  const [tags, setTags] = useState('')

  async function load() {
    const [list, cats] = await Promise.all([
      supabase.rpc('admin_arcade_games'),
      supabase.from('arcade_categories').select('id, name').order('position'),
    ])
    if (list.error) return setFailed('Could not load the games.')
    setFailed('')
    setGames((list.data ?? []) as Game[])
    setCategories((cats.data ?? []) as Category[])
  }

  useEffect(() => {
    load()
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function open(game: Game | null) {
    const next = game ?? BLANK
    setIsNew(!game)
    setForm({ ...next })
    setHowTo(next.how_to.join('\n'))
    setTags(next.tags.join('\n'))
  }

  function set<K extends keyof Game>(key: K, value: Game[K]) {
    setForm((now) => (now ? { ...now, [key]: value } : now))
  }

  function onSave(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    const slug = isNew ? form.slug || slugOf(form.name) : form.slug
    run(async () => {
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) return 'The address name needs 2 to 40 small letters, numbers or dashes.'
      if (!form.name.trim() || !form.play_url.trim()) return 'A game needs a name and the address it plays at.'
      if (isNew && games?.some((g) => g.slug === slug)) return 'Another game already has that address name.'
      const { error: problem } = await supabase.rpc('admin_arcade_game_save', {
        p_game: { ...form, slug, how_to: lines(howTo), tags: lines(tags) },
      })
      if (problem) return 'The game could not be saved. Check the boxes and try again.'
      await load()
      setForm(null)
    }, isNew ? 'Game added.' : 'Game saved.')
  }

  if (form) {
    return (
      <form onSubmit={onSave}>
        <h3 className="subhead">{isNew ? 'Add a game' : `Change ${form.name}`}</h3>
        <div className="field-grid">
          <label>
            Name
            <input required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label>
            Address name {isNew ? '(left empty, it is made from the name)' : '(cannot change)'}
            <input
              maxLength={40}
              disabled={!isNew}
              placeholder={slugOf(form.name) || 'neon-pinball'}
              value={form.slug}
              onChange={(e) => set('slug', e.target.value.toLowerCase())}
            />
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
            Status
            <select value={form.status} onChange={(e) => set('status', e.target.value)}>
              {STATUSES.map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label>
            Where it plays (a path in the Arcade, or an https address)
            <input
              required
              maxLength={300}
              placeholder="assets/play/neon-pinball/index.html"
              value={form.play_url}
              onChange={(e) => set('play_url', e.target.value)}
            />
          </label>
          <label>
            Picture (16:9)
            <input
              maxLength={300}
              placeholder="assets/play/neon-pinball/poster.jpg"
              value={form.poster_url}
              onChange={(e) => set('poster_url', e.target.value)}
            />
          </label>
          <label>
            Clip (a short animated picture, optional)
            <input
              maxLength={300}
              placeholder="assets/clips/neon-pinball.webp"
              value={form.clip_url}
              onChange={(e) => set('clip_url', e.target.value)}
            />
          </label>
          <label>
            Players
            <input maxLength={30} value={form.players} onChange={(e) => set('players', e.target.value)} />
          </label>
          <label>
            Score board name (empty for none)
            <input maxLength={40} value={form.score_board} onChange={(e) => set('score_board', e.target.value)} />
          </label>
          <label>
            Where it keeps your best (empty for none)
            <input maxLength={60} value={form.best_key} onChange={(e) => set('best_key', e.target.value)} />
          </label>
          <label>
            Colour behind it while it loads (#rrggbb, optional)
            <input maxLength={7} value={form.colour} onChange={(e) => set('colour', e.target.value)} />
          </label>
        </div>
        <label>
          What it is (a line or two)
          <textarea rows={3} maxLength={300} value={form.blurb} onChange={(e) => set('blurb', e.target.value)} />
        </label>
        <label>
          How to play (a line each)
          <textarea rows={5} value={howTo} onChange={(e) => setHowTo(e.target.value)} />
        </label>
        <label>
          Tags (a line each, up to 8)
          <textarea rows={3} value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <div className="row" style={{ margin: '0.8rem 0' }}>
          <label>
            <input type="checkbox" checked={form.phones} onChange={(e) => set('phones', e.target.checked)} /> Works on
            phones
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.opens_elsewhere}
              onChange={(e) => set('opens_elsewhere', e.target.checked)}
            />{' '}
            Its card opens another website
          </label>
        </div>
        <Status error={error} info="" />
        <div className="row">
          <button type="submit" className="small" disabled={busy}>
            {isNew ? 'Add the game' : 'Save'}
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
      <Status error="" info={info} />
      {games && games.length === 0 && <p className="empty">No games yet.</p>}
      {games && games.length > 0 && (
        <ul className="list">
          {games.map((game) => (
            <li key={game.slug}>
              <div className="item-text">
                <strong>
                  {game.name}{' '}
                  {game.status !== 'live' && <span className="badge neutral">{game.status === 'draft' ? 'Draft' : 'Hidden'}</span>}
                </strong>
                <span className="muted" style={{ overflowWrap: 'anywhere' }}>
                  {categories.find((c) => c.id === game.category)?.name ?? game.category} · {number.format(game.plays)}{' '}
                  plays · arcade.monteworks.com/game/{game.slug}
                </span>
              </div>
              <button type="button" className="secondary small" onClick={() => open(game)}>
                Change
              </button>
            </li>
          ))}
        </ul>
      )}
      <div style={{ marginTop: '1rem' }}>
        <button type="button" className="small" onClick={() => open(null)}>
          Add a game
        </button>
      </div>
    </>
  )
}
