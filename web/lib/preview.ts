import type { SupabaseClient } from '@supabase/supabase-js'
import type { Post, Viewer, Visibility } from '@/lib/profile'

// "View as" on a player's own page (/u/<username>?as=friend): the page as somebody else gets it.
// The owner's own copy of the page already holds everything the others see, so nothing extra is
// asked of the database; these rules mirror profile_visible() and public_profile() there
// (supabase/migrations/20261215000200_social_profiles.sql). Change them together.

export type PreviewAs = 'friend' | 'stranger' | 'visitor' | 'lists'

export const PREVIEWS: { id: PreviewAs; label: string; text: string }[] = [
  { id: 'friend', label: 'A friend', text: 'This is your page as your friends see it.' },
  { id: 'stranger', label: 'A stranger', text: 'This is your page for a signed-in player who isn’t your friend.' },
  { id: 'visitor', label: 'Signed out', text: 'This is your page for someone who isn’t signed in.' },
  { id: 'lists', label: 'In lists', text: 'This is how you look outside your page, whoever can open it.' },
]

export function previewAs(value: string | string[] | undefined): PreviewAs | null {
  return PREVIEWS.find((p) => p.id === value)?.id ?? null
}

export function previewPath(username: string, as: PreviewAs): string {
  return `/u/${username}?as=${as}`
}

// Does this person get the page at all?
export function canOpen(visibility: Visibility, as: PreviewAs): boolean {
  if (visibility === 'link') return true
  return visibility === 'friends' && as === 'friend'
}

// How this person stands with the owner, as public_profile() would say it. Null is signed out.
export function previewViewer(as: PreviewAs): Viewer | null {
  if (as === 'visitor') return null
  const friend = as === 'friend'
  return { relation: friend ? 'friends' : 'none', can_post: false, can_comment: friend, can_report: true }
}

// The owner's posts as this person gets them. Only the links on commenters' names differ: they
// depend on who is looking. Someone else's page counts as open when anyone with the link may see it.
export async function previewPosts(
  supabase: SupabaseClient,
  posts: Post[],
  owner: string,
): Promise<Post[]> {
  const others = new Set(posts.flatMap((post) => post.comments.map((c) => c.user_id)).filter((id) => id !== owner))
  const open = new Set([owner])
  if (others.size > 0) {
    const { data } = await supabase.from('profiles').select('id').in('id', [...others]).eq('visibility', 'link')
    for (const row of data ?? []) open.add(row.id as string)
  }
  return posts.map((post) => ({
    ...post,
    comments: post.comments.map((c) => ({ ...c, has_page: c.has_page && open.has(c.user_id) })),
  }))
}
