'use client'

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import {
  DEFAULT_DESIGN,
  LIGHTS,
  PARTS,
  readDesign,
  savedDesign,
  type Design,
  type GameCard,
  type Part,
  type SavedDesign,
  type Style,
  type StyleKind,
} from '@/lib/design'
import { profileProblem } from '@/lib/profile'
import { Backdrop } from '@/app/ui/marquee'

type Props = {
  name: string
  saved: SavedDesign
  design: Design
  styles: Style[]
  games: GameCard[]
  light: string
  onChange: (design: SavedDesign) => void
  onClose: () => void
}

const TABS = [
  { id: 'name', label: 'Name' },
  { id: 'lights', label: 'Lights' },
  { id: 'backdrop', label: 'Backdrop' },
  { id: 'layout', label: 'Layout' },
  { id: 'show', label: 'Shown' },
] as const
type Tab = (typeof TABS)[number]['id']

// These read badly in capitals, so choosing one turns them off (and the player can turn them back on).
const LOWER = ['script', 'clean', 'typewriter', 'grand']

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)]
}

// The owner's panel for designing their page. The page behind it changes with every choice; nobody
// else sees any of it until it's saved.
export function Designer({ name, saved, design, styles, games, light, onChange, onClose }: Props) {
  const supabase = createClient()
  const router = useRouter()
  const [tab, setTab] = useState<Tab>('name')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)

  const changed = JSON.stringify(savedDesign(design)) !== JSON.stringify(savedDesign(readDesign(saved)))

  useEffect(() => {
    window.scrollTo({ top: 0 })
    heading.current?.focus({ preventScroll: true })
  }, [])

  // Leaving with changes that aren't saved asks first.
  useEffect(() => {
    if (!changed) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [changed])

  const set = (change: Partial<Design>) => onChange({ ...design, ...change })
  const of = (kind: StyleKind) => styles.filter((style) => style.kind === kind)

  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('profile_set_design', { p_design: savedDesign(design) }).then(
      (answer) => answer,
      () => ({ error: { message: '' } }),
    )
    setBusy(false)
    if (error) return setError(profileProblem(error))
    router.refresh()
    onClose()
  }

  function close() {
    if (changed && !window.confirm('Leave without saving your changes?')) return
    onClose()
  }

  function surprise() {
    const font = pick(of('font')).id
    set({
      font,
      caps: !LOWER.includes(font),
      sign: pick(of('sign')).id,
      light: pick(of('light')).id,
      frame: pick(of('frame')).id,
      motion: pick(of('motion')).id,
      backdrop: pick(of('backdrop')).id,
      opener: pick(of('opener')).id,
      picture: pick(of('picture').filter((style) => style.id !== 'none')).id,
      panel: pick(of('panel')).id,
      centred: Math.random() < 0.6,
      tilt: Math.random() < 0.25,
    })
  }

  function move(part: Part, by: number) {
    const order = design.order.filter((p) => p !== part)
    order.splice(design.order.indexOf(part) + by, 0, part)
    set({ order })
  }

  const words = (kind: StyleKind, label: string) => (
    <Choice label={label}>
      {of(kind).map((style) => (
        <Option key={style.id} on={design[kind] === style.id} onPick={() => set({ [kind]: style.id })}>
          {style.name}
        </Option>
      ))}
    </Choice>
  )

  return (
    <section className="designer" aria-label="Design your page">
      <header className="designer-head">
        <h2 ref={heading} tabIndex={-1}>
          Design your page
        </h2>
        <button type="button" className="secondary small" onClick={surprise}>
          Surprise me
        </button>
      </header>

      <div className="designer-tabs" role="tablist" aria-label="Parts of the design">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="designer-body" role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label} key={tab}>
        {tab === 'name' && (
          <>
            <Choice label="Font" className="fonts">
              {of('font').map((style) => (
                <Option
                  key={style.id}
                  on={design.font === style.id}
                  onPick={() => set({ font: style.id, caps: !LOWER.includes(style.id) })}
                >
                  <span className={`sample font-${style.id}`}>{name}</span>
                  <small>{style.name}</small>
                </Option>
              ))}
            </Choice>
            {words('size', 'Size')}
            {words('sign', 'Letters')}
            <fieldset>
              <legend>Setting</legend>
              <Switch label="Capitals" on={design.caps} onChange={(caps) => set({ caps })} />
              <Switch label="Centred" on={design.centred} onChange={(centred) => set({ centred })} />
              <Switch label="Tilted" on={design.tilt} onChange={(tilt) => set({ tilt })} />
            </fieldset>
            {words('opener', 'Line above your name')}
            {words('picture', 'Picture')}
          </>
        )}

        {tab === 'lights' && (
          <>
            <Choice label="Colour">
              {of('light').map((style) =>
                style.id === 'auto' ? (
                  <Option key="auto" on={design.light === 'auto'} onPick={() => set({ light: 'auto' })}>
                    {style.name}
                  </Option>
                ) : (
                  <button
                    key={style.id}
                    type="button"
                    className="choice lamp"
                    title={style.name}
                    aria-label={style.name}
                    aria-pressed={design.light === style.id}
                    style={{ '--light': LIGHTS[style.id] } as CSSProperties}
                    onClick={() => set({ light: style.id })}
                  />
                ),
              )}
            </Choice>
            {words('frame', 'Round the sign')}
            {words('motion', 'How they behave')}
          </>
        )}

        {tab === 'backdrop' && (
          <>
            <Choice label="Scene" className="scenes">
              {of('backdrop').map((style) => (
                <Option key={style.id} on={design.backdrop === style.id} onPick={() => set({ backdrop: style.id })}>
                  <Backdrop scene={style.id === 'auto' ? 'plain' : style.id} dim="light" light={light} small />
                  {style.name}
                </Option>
              ))}
            </Choice>
            {words('dim', 'House lights')}
          </>
        )}

        {tab === 'layout' && (
          <>
            <fieldset>
              <legend>Order</legend>
              <ul className="reorder">
                {design.order.map((part, i) => (
                  <li key={part}>
                    {PARTS[part].label}
                    <span className="row">
                      <button
                        type="button"
                        className="secondary small"
                        aria-label={`Move ${PARTS[part].label} up`}
                        disabled={i === 0}
                        onClick={() => move(part, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="secondary small"
                        aria-label={`Move ${PARTS[part].label} down`}
                        disabled={i === design.order.length - 1}
                        onClick={() => move(part, 1)}
                      >
                        ↓
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="muted small-text" style={{ margin: '0.6rem 0 0' }}>
                On a wide screen, games, pins and leaderboards sit beside your posts.
              </p>
            </fieldset>
            {words('panel', 'Panels')}
            {words('text', 'Your words')}
          </>
        )}

        {tab === 'show' && (
          <>
            <Choice label="Game in the spotlight">
              <Option on={design.spotlight === 'auto'} onPick={() => set({ spotlight: 'auto' })}>
                The one I play
              </Option>
              {games.map((game) => (
                <Option key={game.id} on={design.spotlight === game.id} onPick={() => set({ spotlight: game.id })}>
                  {game.name}
                </Option>
              ))}
              <Option on={design.spotlight === 'none'} onPick={() => set({ spotlight: 'none' })}>
                None
              </Option>
            </Choice>
            <fieldset>
              <legend>On your page</legend>
              <Switch
                label="Career and numbers"
                text="Your rank and totals in each game"
                on={design.numbers}
                onChange={(numbers) => set({ numbers })}
              />
              <Switch
                label="The bad nights"
                text="The numbers you’d rather forget"
                on={design.bad_nights && design.numbers}
                disabled={!design.numbers}
                onChange={(bad_nights) => set({ bad_nights })}
              />
              <Switch label="Games" text={PARTS.games.text} on={design.games} onChange={(on) => set({ games: on })} />
              <Switch label="Pins" text={PARTS.pins.text} on={design.pins} onChange={(pins) => set({ pins })} />
              <Switch label="Leaderboards" text={PARTS.boards.text} on={design.boards} onChange={(boards) => set({ boards })} />
            </fieldset>
            <p className="muted small-text">What you switch off isn&rsquo;t sent to anyone who opens your page.</p>
          </>
        )}
      </div>

      <footer className="designer-foot">
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="secondary small" onClick={close} disabled={busy}>
          {changed ? 'Cancel' : 'Close'}
        </button>
        <button type="button" className="link" onClick={() => onChange(DEFAULT_DESIGN)} disabled={busy}>
          Start over
        </button>
        <button type="button" className="small save" onClick={save} disabled={busy || !changed} aria-busy={busy}>
          Save
        </button>
      </footer>
    </section>
  )
}

function Choice({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className={className ? `choices ${className}` : 'choices'}>{children}</div>
    </fieldset>
  )
}

function Option({ on, onPick, children }: { on: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="choice" aria-pressed={on} onClick={onPick}>
      {children}
    </button>
  )
}

function Switch({
  label,
  text,
  on,
  disabled,
  onChange,
}: {
  label: string
  text?: string
  on: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <label className="switch">
      <span>
        {label}
        {text && <small>{text}</small>}
      </span>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}
