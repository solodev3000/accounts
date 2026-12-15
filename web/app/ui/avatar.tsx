function initials(name: string): string {
  const words = name.trim().split(/[\s_.@-]+/).filter(Boolean)
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)
  return letters.toUpperCase() || '?'
}

// A stable colour per person, picked from the seed (their user id).
function hue(seed: string): number {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) % 360
  return hash
}

type Props = {
  name: string
  seed: string
  large?: boolean
  // The player's picture, if they have one. Without it: their initials on their colour.
  url?: string | null
  // Shows a presence dot: true is online, false is offline.
  online?: boolean
}

export function Avatar({ name, seed, large, url, online }: Props) {
  const h = hue(seed)
  return (
    <span
      className={large ? 'avatar large' : 'avatar'}
      style={{ background: `linear-gradient(135deg, hsl(${h} 70% 58%), hsl(${(h + 50) % 360} 65% 38%))` }}
      aria-hidden="true"
    >
      {url ? <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : initials(name)}
      {online !== undefined && <span className={online ? 'presence on' : 'presence'} />}
    </span>
  )
}
