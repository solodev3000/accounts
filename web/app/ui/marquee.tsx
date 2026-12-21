import type { CSSProperties, ReactNode } from 'react'
import { Avatar } from './avatar'
import { LETTER_WIDTH, OPENERS, PICTURE_SCENES, type Design } from '@/lib/design'
import '../marquee.css'

type SignProps = {
  name: string
  seed: string
  url?: string | null
  online?: boolean
  // the small line under the name
  line?: ReactNode
  design: Design
  light: string
  // the small one on the account page, where the name isn't the page's heading
  mini?: boolean
}

// A player's name in lights.
export function Marquee({ name, seed, url, online, line, design, light, mini }: SignProps) {
  const opener = OPENERS[design.opener]
  const classes = [
    'marquee',
    `frame-${design.frame}`,
    `sign-${design.sign}`,
    `motion-${design.motion}`,
    `size-${design.size}`,
    design.centred ? 'centred' : '',
    design.tilt ? 'tilted' : '',
    mini ? 'mini' : '',
  ]
  // Long names shrink to fit the sign (see .marquee-name).
  const letters = Math.max([...name].length, 4) * (LETTER_WIDTH[design.font] ?? 0.65)
  const style = { '--light': light, '--letters': letters.toFixed(2) } as CSSProperties
  const Name = mini ? 'strong' : 'h1'
  return (
    <div className={classes.filter(Boolean).join(' ')} style={style}>
      <div className="marquee-face">
        {design.picture !== 'none' && (
          <span className={`marquee-picture picture-${design.picture}`}>
            <Avatar name={name} seed={seed} url={url} large online={online} />
          </span>
        )}
        <div className="marquee-words">
          {opener && <span className="marquee-opener">{opener}</span>}
          <Name className={`marquee-name font-${design.font}${design.caps ? ' caps' : ''}`}>
            <span>{name}</span>
          </Name>
          {line && <span className="marquee-line">{line}</span>}
        </div>
      </div>
    </div>
  )
}

// What's behind the sign: a picture, or one of the scenes drawn in CSS. Coloured by the light.
export function Backdrop({ scene, dim, light, small }: { scene: string; dim: string; light: string; small?: boolean }) {
  const picture = PICTURE_SCENES.includes(scene)
  const style = {
    '--light': light,
    ...(picture ? { backgroundImage: `url(/scenes/${scene}${small ? '-small' : ''}.webp)` } : {}),
  } as CSSProperties
  return (
    <div className={`backdrop dim-${dim}`} aria-hidden="true">
      <div className={picture ? 'scene scene-picture' : `scene scene-${scene}`} style={style} />
    </div>
  )
}

// The closed curtain behind the sign-in pages.
export function House() {
  return (
    <div className="auth-house">
      <Backdrop scene="curtain" dim="medium" light="#ff4638" />
    </div>
  )
}
