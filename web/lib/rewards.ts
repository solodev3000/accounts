// The daily login reward's id in the database (see supabase/migrations, daily_login_reward).
// Kept here, not in the button's file: the account page reads it on the server, and a value
// exported from a 'use client' file doesn't reach the server as its text.
export const DAILY_REWARD = 'monteworks:daily-login'
