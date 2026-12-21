// The design of a player's page. What may be chosen is decided by the database (profile_styles and
// profile_set_design(), supabase/migrations/20261219000100_name_in_lights.sql); this file says what
// each choice means here, and app/marquee.css draws it. A new style needs its row there and its look here.

export type Part = 'spotlight' | 'posts' | 'games' | 'pins' | 'boards'

export const PARTS: Record<Part, { label: string; text: string }> = {
  spotlight: { label: 'Spotlight', text: 'The game that leads your page' },
  posts: { label: 'Posts', text: 'What you write, and your friends’ comments' },
  games: { label: 'Games', text: 'The other games you play' },
  pins: { label: 'Pins', text: 'The badges you unlocked' },
  boards: { label: 'Leaderboards', text: 'Your places and best scores' },
}

export type Design = {
  backdrop: string
  dim: string
  font: string
  size: string
  sign: string
  light: string
  frame: string
  motion: string
  opener: string
  picture: string
  panel: string
  text: string
  // a game's id, 'auto' or 'none'
  spotlight: string
  order: Part[]
  caps: boolean
  tilt: boolean
  centred: boolean
  numbers: boolean
  bad_nights: boolean
  games: boolean
  pins: boolean
  boards: boolean
}

// What the database keeps: only what the player chose.
export type SavedDesign = Partial<Design>

export type StyleKind =
  | 'backdrop' | 'dim' | 'font' | 'size' | 'sign' | 'light' | 'frame' | 'motion' | 'opener' | 'picture' | 'panel' | 'text'
export type Style = { kind: StyleKind; id: string; name: string }

export const DEFAULT_DESIGN: Design = {
  backdrop: 'auto',
  dim: 'medium',
  font: 'poster',
  size: 'large',
  sign: 'neon',
  light: 'auto',
  frame: 'bulbs',
  motion: 'chase',
  opener: 'tonight',
  picture: 'round',
  panel: 'glass',
  text: 'clean',
  spotlight: 'auto',
  order: ['spotlight', 'posts', 'games', 'pins', 'boards'],
  caps: true,
  tilt: false,
  centred: true,
  numbers: true,
  bad_nights: true,
  games: true,
  pins: true,
  boards: true,
}

export function readDesign(saved: SavedDesign | null | undefined): Design {
  return { ...DEFAULT_DESIGN, ...(saved ?? {}) }
}

// Only what differs from the default is kept, so a better default later reaches pages that never chose.
export function savedDesign(design: Design): SavedDesign {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  return Object.fromEntries(
    Object.entries(design).filter(([key, value]) => !same(value, DEFAULT_DESIGN[key as keyof Design])),
  ) as SavedDesign
}

export const LIGHTS: Record<string, string> = {
  red: '#ff4638',
  amber: '#ffb547',
  pink: '#ff5fa8',
  violet: '#a98bff',
  blue: '#5b9bff',
  cyan: '#7fe9ff',
  green: '#5fe08a',
  white: '#f4efe6',
}
const HOUSE_LIGHT = LIGHTS.amber
const HOUSE_SCENE = 'curtain'

export const OPENERS: Record<string, string> = {
  tonight: 'Tonight',
  'now-playing': 'Now Playing',
  'one-night': 'One Night Only',
  demand: 'Back by Popular Demand',
  'sold-out': 'Sold Out',
  'held-over': 'Held Over',
  'and-introducing': 'And Introducing',
  'the-one-and-only': 'The One and Only',
  none: '',
}

// How wide one letter of each font is, as a share of its height: long names shrink to fit the sign.
export const LETTER_WIDTH: Record<string, number> = {
  poster: 0.47,
  tubes: 0.92,
  deco: 0.64,
  script: 0.52,
  slab: 0.76,
  comic: 0.5,
  typewriter: 0.62,
  pixel: 1.02,
  grand: 0.9,
  spooky: 0.48,
  block: 0.76,
  clean: 0.64,
}

// The backdrops that are pictures (/scenes/<id>.webp); the others are drawn in CSS.
export const PICTURE_SCENES = [
  'strip', 'marquee', 'fireworks', 'stage', 'tunnel', 'backstage', 'lobby', 'casino', 'vip', 'upstairs',
]

export type Need = { label: string; have: number; need: number }
export type Career = { name: string; step: number; steps: string[]; progress: number | null; needs: Need[] }
export type Stat = { id: string; label: string; value: number; format: 'number' | 'percent' | 'money'; tone: 'good' | 'bad' }
export type GameCard = {
  id: string
  name: string
  tagline: string
  colour: string | null
  art: string | null
  scene: string | null
  link: string | null
  heading: string
  career: Career | null
  stats: Stat[]
}

// The light and the scene of a page: the player's choice, or those of the game in the spotlight.
export function lightOf(design: Design, lead: GameCard | null): string {
  return LIGHTS[design.light] ?? lead?.colour ?? HOUSE_LIGHT
}

export function sceneOf(design: Design, lead: GameCard | null): string {
  return design.backdrop === 'auto' ? (lead?.scene ?? HOUSE_SCENE) : design.backdrop
}

// The games as everyone else gets them: the database leaves these out for others, but sends the
// owner all of it, so that the designer can show what a switch does before it's saved.
export function gamesShown(games: GameCard[], design: Design, lead: string | null): GameCard[] {
  return games
    .filter((game) => design.games || game.id === lead)
    .map((game) => ({
      ...game,
      career: design.numbers ? game.career : null,
      stats: design.numbers ? game.stats.filter((stat) => design.bad_nights || stat.tone === 'good') : [],
    }))
}

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function statText(stat: Stat): string {
  const value = whole.format(stat.value)
  return stat.format === 'percent' ? `${value}%` : stat.format === 'money' ? `$${value}` : value
}
