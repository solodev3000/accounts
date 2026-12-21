// Shared by the public page (/u/<username>), the account page and the admin page. The rules
// themselves live in the database (supabase/migrations/20261215000200_social_profiles.sql); these
// numbers only shape the forms.

export const BIO_MAX = 200
export const POST_MAX = 500
export const COMMENT_MAX = 300
export const POSTS_PER_PAGE = 10

// The website whose ban stops a player posting, commenting and changing their picture, bio or names.
export const PROFILE_BAN_PRODUCT = 'monteworks'

// Pictures are premade (public.profile_pictures), drawn in the Kill Comedy icon style and served from this site's
// public/avatars folder. Nobody uploads one.
export type ProfilePicture = { id: string; name: string; grp: string }

export function pictureUrl(id: string): string {
  return `/avatars/${encodeURIComponent(id)}.png`
}

export type Visibility = 'private' | 'friends' | 'link'

export const VISIBILITY: { id: Visibility; label: string; text: string }[] = [
  { id: 'private', label: 'Only me', text: 'Nobody else can open your page.' },
  { id: 'friends', label: 'Friends', text: 'Your friends can open your page and comment on your posts.' },
  { id: 'link', label: 'Anyone with the link', text: 'Anyone with the link can open your page. Only friends can comment.' },
]

export type ReportKind = 'picture' | 'bio' | 'name' | 'post' | 'comment'

export const REPORT_REASONS: { id: string; label: string }[] = [
  { id: 'offensive', label: 'Offensive or rude' },
  { id: 'harassment', label: 'Bullying or harassment' },
  { id: 'spam', label: 'Spam or ads' },
  { id: 'impersonation', label: 'Pretending to be someone else' },
  { id: 'other', label: 'Something else' },
]

export const REPORT_KINDS: Record<ReportKind, string> = {
  picture: 'Picture',
  bio: 'Bio',
  name: 'Name',
  post: 'Post',
  comment: 'Comment',
}

export type Badge = {
  id: string
  name: string
  game: string | null
  // its game's light, "#rrggbb"
  colour?: string | null
  unlocked_at: string
  hidden?: boolean
}

export type Comment = {
  id: number
  user_id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  body: string
  created_at: string
  has_page: boolean
}

export type Post = { id: number; body: string; created_at: string; comments: Comment[] }

export type Relation = 'self' | 'friends' | 'outgoing' | 'incoming' | 'none'

export type Viewer = { relation: Relation; can_post: boolean; can_comment: boolean; can_report: boolean }

// The name to show for a player.
export function shownName(displayName: string | null | undefined, username: string | null | undefined): string {
  return displayName || username || 'Player'
}

const stamp = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
})

// "Dec 15, 2026, 10:30 UTC": the same on the server and in the browser.
export function postedAt(at: string): string {
  return `${stamp.format(new Date(at))} UTC`
}

// Names raised by the profile functions in the database.
const PROBLEMS: Record<string, string> = {
  not_signed_in: 'Sign in first.',
  sign_in_needed: 'Sign in with a full account first. Guest accounts can’t do this.',
  profile_banned: 'You can’t do that while you’re banned from posting. See your account page.',
  username_needed: 'Pick a username first. It becomes your page’s address.',
  bad_post: `A post is 1 to ${POST_MAX} characters.`,
  too_many_posts: 'That’s 20 posts today. Try again tomorrow.',
  no_post: 'That post isn’t there any more.',
  friends_only: 'Only friends can comment here.',
  bad_comment: `A comment is 1 to ${COMMENT_MAX} characters.`,
  too_many_comments: 'That’s 100 comments today. Try again tomorrow.',
  post_full: 'This post has as many comments as it can take.',
  no_comment: 'That comment isn’t there any more.',
  bad_bio: `A bio is up to ${BIO_MAX} characters.`,
  bad_picture: 'That picture isn’t one you can pick.',
  unknown_sku: 'That badge isn’t there any more.',
  bad_report: 'Pick a reason.',
  bad_design: 'One of those choices isn’t there any more. Reload the page and try again.',
  nothing_to_report: 'That isn’t there any more.',
  bad_target: 'You can’t add that player.',
  not_allowed: 'You can’t add that player.',
  too_many_requests: 'You have too many friend requests waiting.',
  no_pending_request: 'That request is no longer there.',
}

export function profileProblem(error: { message?: string | null } | null | undefined): string {
  return (error?.message && PROBLEMS[error.message]) || 'Something went wrong. Try again.'
}
