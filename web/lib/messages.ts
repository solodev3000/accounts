// Turns Supabase error codes into short text for people.

const FALLBACK = 'Something went wrong. Try again.'

const AUTH: Record<string, string> = {
  invalid_credentials: 'Wrong email or password.',
  otp_expired: 'That code is wrong or has expired.',
  email_not_confirmed: 'Confirm your email first.',
  weak_password: 'Password is too weak. Use at least 8 characters.',
  same_password: 'That is already your password.',
  user_already_exists: 'That email already has an account.',
  email_exists: 'That email is already in use.',
  email_address_invalid: 'That email address is not valid.',
  validation_failed: 'Check what you entered and try again.',
  over_email_send_rate_limit: 'Too many emails sent. Wait a bit and try again.',
  over_request_rate_limit: 'Too many attempts. Wait a bit and try again.',
  signup_disabled: 'New accounts are closed right now.',
  provider_disabled: 'That sign-in method is not available.',
  email_provider_disabled: 'Email sign-in is not available.',
  identity_already_exists: 'That sign-in method belongs to another account.',
  single_identity_not_deletable: 'You cannot remove your only sign-in method.',
  manual_linking_disabled: 'Linking is not available.',
  user_banned: 'This account is suspended.',
  session_not_found: 'Your session ended. Sign in again.',
  session_expired: 'Your session ended. Sign in again.',
}

// Names raised by the SQL functions (see supabase/migrations).
const RPC: Record<string, string> = {
  not_signed_in: 'Sign in first.',
  redirect_not_allowed: 'This app is not allowed to sign in from that address.',
  guest_accounts_cannot_hand_off: 'Guest accounts cannot sign in to other apps. Sign in with a full account.',
  bad_code_challenge: 'The sign-in request is not valid. Go back to the app and try again.',
  bad_target: 'You cannot add that player.',
  not_allowed: 'You cannot add that player.',
  too_many_requests: 'You have too many pending requests.',
  no_pending_request: 'That request is no longer there.',
  reward_limit_reached: 'You already have today\u2019s reward.',
  reward_on_cooldown: 'That reward is not ready yet.',
  unknown_reward: 'That reward is not available.',
  not_banned: 'That ban has already ended.',
  already_appealed: 'You have already appealed this ban.',
  bad_appeal: 'Write your appeal in up to 1,000 characters.',
  sign_in_again: 'For safety, sign in again first, then delete the account within 15 minutes.',
}

type ErrorLike = { code?: string | null; message?: string | null } | null | undefined

export function authMessage(error: ErrorLike): string {
  return (error?.code && AUTH[error.code]) || FALLBACK
}

export function rpcMessage(error: ErrorLike): string {
  return (error?.message && RPC[error.message]) || FALLBACK
}

export function profileMessage(error: ErrorLike): string {
  if (error?.message === 'profile_banned') return 'You can’t change your names while you’re banned from posting.'
  if (error?.code === '23505') return 'That username is taken.'
  if (error?.code === '23514') return 'Use 3-20 letters, numbers or underscores for the username, and up to 32 characters for the display name.'
  return FALLBACK
}
