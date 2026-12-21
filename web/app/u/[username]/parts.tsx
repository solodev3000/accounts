import type { CSSProperties } from 'react'
import { statText, type Career, type GameCard, type Stat } from '@/lib/design'
import type { Badge } from '@/lib/profile'

// The parts of a player's page besides their posts. Any game can be in the spotlight: what it shows
// there comes from its rows in the database (game_spotlights, game_stats, game_ranks).

const number = new Intl.NumberFormat('en-US')

function gameLight(colour: string | null | undefined): CSSProperties {
  return (colour ? { '--game': colour } : { '--game': 'var(--light)' }) as CSSProperties
}

function Art({ game }: { game: GameCard }) {
  return game.art ? (
    <div className="spotlight-art" style={{ backgroundImage: `url(/games/${game.art}.webp)` }} aria-hidden="true" />
  ) : null
}

function CareerLadder({ career }: { career: Career }) {
  const next = career.steps[career.step + 1]
  return (
    <div className="career">
      <p className="career-now">
        <strong>{career.name}</strong>
        {next ? ` · next up: ${next}` : ' · top of the bill'}
      </p>
      <ol className="rungs" aria-label="Career">
        {career.steps.map((step, i) => (
          <li
            key={step}
            className={i < career.step ? 'lit' : i === career.step ? 'lit now' : undefined}
            aria-current={i === career.step ? 'step' : undefined}
            style={i === career.step + 1 ? ({ '--filled': `${career.progress ?? 0}%` } as CSSProperties) : undefined}
          >
            {step}
          </li>
        ))}
      </ol>
      {career.needs.length > 0 && (
        <ul className="needs" aria-label={`What ${next} takes`}>
          {career.needs.map((need) => (
            <li key={need.label} className={need.have >= need.need ? 'met' : undefined}>
              {need.label}{' '}
              <b>
                {number.format(need.have)}/{number.format(need.need)}
              </b>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Numbers({ stats, bad }: { stats: Stat[]; bad?: boolean }) {
  return (
    <ul className={bad ? 'stats bad' : 'stats'}>
      {stats.map((stat) => (
        <li key={stat.id}>
          <b>{statText(stat)}</b>
          {stat.label}
        </li>
      ))}
    </ul>
  )
}

export function Spotlight({ game, playing }: { game: GameCard; playing: boolean }) {
  // A row of zeros says nothing; what hasn't happened yet stays off.
  const good = game.stats.filter((s) => s.tone === 'good' && s.value > 0)
  const bad = game.stats.filter((s) => s.tone === 'bad' && s.value > 0)
  return (
    <section className="part spotlight" style={gameLight(game.colour)}>
      <Art game={game} />
      <p className="eyebrow">{playing ? 'Playing right now' : 'In the spotlight'}</p>
      <h2>{game.name}</h2>
      {game.tagline && <p className="spotlight-tagline">{game.tagline}</p>}
      {game.career && <CareerLadder career={game.career} />}
      {good.length > 0 && <Numbers stats={good} />}
      {bad.length > 0 && (
        <>
          <h3 className="bad-nights">The bad nights</h3>
          <Numbers stats={bad} bad />
        </>
      )}
      {game.link && (
        <p className="spotlight-foot">
          <a href={game.link}>About {game.name}</a>
        </p>
      )}
    </section>
  )
}

export function Games({ games }: { games: GameCard[] }) {
  return (
    <section className="part">
      <h2>Also plays</h2>
      <ul className="game-tiles">
        {games.map((game) => (
          <li key={game.id} className="game-tile" style={gameLight(game.colour)}>
            <Art game={game} />
            <strong>{game.name}</strong>
            <span>{game.career?.name ?? game.tagline}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// The shapes a pin can be cut to; which one is fixed by the item's id.
const SHAPES = [
  'M40 4a36 36 0 1 1 0 72a36 36 0 1 1 0-72Z',
  'M40 4 72 14v26c0 18-13 30-32 36C21 70 8 58 8 40V14Z',
  'M40 3l11 12 16-2 2 16 12 11-12 11-2 16-16-2-11 12-11-12-16 2-2-16L-1 40l12-11 2-16 16 2Z',
  'M8 14h64a4 4 0 0 1 4 4v14a8 8 0 0 0 0 16v14a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V48a8 8 0 0 0 0-16V18a4 4 0 0 1 4-4Z',
]

function shapeOf(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  return SHAPES[hash % SHAPES.length]
}

export function Pin({ badge }: { badge: Badge }) {
  const letters = badge.name
    .split(/\s+/)
    .map((word) => [...word][0])
    .slice(0, 3)
    .join('')
    .toUpperCase()
  const colour = badge.colour ?? '#ffb547'
  const key = `pin-${badge.id.replace(/[^a-z0-9]/gi, '-')}`
  return (
    <svg className="pin" viewBox="-4 -2 88 84" aria-hidden="true">
      <defs>
        <linearGradient id={`${key}-metal`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff3c9" />
          <stop offset="0.45" stopColor="#d9a441" />
          <stop offset="0.6" stopColor="#8a5a18" />
          <stop offset="1" stopColor="#f4d27c" />
        </linearGradient>
        <linearGradient id={`${key}-shine`} x1="0" y1="0" x2="0.7" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={shapeOf(badge.id)} fill={colour} stroke={`url(#${key}-metal)`} strokeWidth="5" strokeLinejoin="round" />
      <path d={shapeOf(badge.id)} fill={`url(#${key}-shine)`} />
      <text x="40" y="46" textAnchor="middle" fill="#140d0e">
        {letters}
      </text>
    </svg>
  )
}

const unlocked = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function Pins({ badges }: { badges: Badge[] }) {
  return (
    <section className="part">
      <h2>Pins</h2>
      <ul className="pins">
        {badges.map((badge) => (
          <li key={badge.id}>
            <Pin badge={badge} />
            <strong>{badge.name}</strong>
            {badge.game && <span>{badge.game}</span>}
            <span>{unlocked.format(new Date(badge.unlocked_at))}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export type Rank = { leaderboard: string; name: string; product: string; score: number; rank: number }

export function Boards({ ranks }: { ranks: Rank[] }) {
  return (
    <section className="part">
      <h2>Leaderboards</h2>
      <ul className="places">
        {ranks.map((rank) => (
          <li key={rank.leaderboard}>
            <span className={rank.rank <= 3 ? 'place podium' : 'place'}>#{number.format(rank.rank)}</span>
            <span>
              {rank.product}
              <small>{rank.name}</small>
            </span>
            <b>{number.format(rank.score)}</b>
          </li>
        ))}
      </ul>
    </section>
  )
}
