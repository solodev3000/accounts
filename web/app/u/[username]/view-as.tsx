'use client'

import Link from 'next/link'
import { PREVIEWS, previewPath, type PreviewAs } from '@/lib/preview'
import { EyeIcon } from '@/app/ui/icons'

// The owner's switch between their own view of the page and everybody else's.
// `shut`: the person being previewed can't open the page.
// `onDesign`: opens the designer, from the owner's own view.
export function ViewAs({
  username,
  as,
  shut,
  onDesign,
}: {
  username: string
  as: PreviewAs | null
  shut: boolean
  onDesign?: () => void
}) {
  const chosen = PREVIEWS.find((p) => p.id === as)
  return (
    <section className="view-as" aria-label="See your page as someone else">
      <span className="view-as-title">
        <EyeIcon size={16} />
        View as
      </span>
      <nav className="segmented five" aria-label="View as">
        <Link href={`/u/${username}`} scroll={false} aria-current={as === null ? 'page' : undefined}>
          You
        </Link>
        {PREVIEWS.map((p) => (
          <Link key={p.id} href={previewPath(username, p.id)} scroll={false} aria-current={p.id === as ? 'page' : undefined}>
            {p.label}
          </Link>
        ))}
      </nav>
      {onDesign && (
        <button type="button" className="small" onClick={onDesign}>
          Design your page
        </button>
      )}
      {chosen && (
        <p className="muted small-text" role="status">
          {shut ? 'Your page is closed to them.' : `${chosen.text} The buttons are only for show here.`}
        </p>
      )}
    </section>
  )
}
