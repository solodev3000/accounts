import {
  Alfa_Slab_One,
  Anton,
  Bangers,
  Bricolage_Grotesque,
  Bungee,
  Cinzel_Decorative,
  Creepster,
  Inter,
  Limelight,
  Monoton,
  Press_Start_2P,
  Special_Elite,
  Yellowtail,
} from 'next/font/google'

// Every font is fetched when the site is built and served from this site, so nobody's browser asks
// Google for one. The first two are the Monteworks look; the rest are the signs a player can choose
// from (profile_styles, kind 'font'), and a browser only loads the ones a page uses.

const head = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-head', display: 'swap' })
const body = Inter({ subsets: ['latin'], variable: '--font-body', display: 'swap' })

const poster = Anton({ subsets: ['latin'], weight: '400', variable: '--font-poster', display: 'swap', preload: false })
const tubes = Monoton({ subsets: ['latin'], weight: '400', variable: '--font-tubes', display: 'swap', preload: false })
const deco = Limelight({ subsets: ['latin'], weight: '400', variable: '--font-deco', display: 'swap', preload: false })
const script = Yellowtail({ subsets: ['latin'], weight: '400', variable: '--font-script', display: 'swap', preload: false })
const slab = Alfa_Slab_One({ subsets: ['latin'], weight: '400', variable: '--font-slab', display: 'swap', preload: false })
const comic = Bangers({ subsets: ['latin'], weight: '400', variable: '--font-comic', display: 'swap', preload: false })
const typewriter = Special_Elite({ subsets: ['latin'], weight: '400', variable: '--font-typewriter', display: 'swap', preload: false })
const pixel = Press_Start_2P({ subsets: ['latin'], weight: '400', variable: '--font-pixel', display: 'swap', preload: false })
const grand = Cinzel_Decorative({ subsets: ['latin'], weight: '700', variable: '--font-grand', display: 'swap', preload: false })
const spooky = Creepster({ subsets: ['latin'], weight: '400', variable: '--font-spooky', display: 'swap', preload: false })
const block = Bungee({ subsets: ['latin'], weight: '400', variable: '--font-block', display: 'swap', preload: false })

export const fontVariables = [head, body, poster, tubes, deco, script, slab, comic, typewriter, pixel, grand, spooky, block]
  .map((font) => font.variable)
  .join(' ')
