import { createBrowserClient } from '@supabase/ssr'
import { env } from '@/lib/env'

// createBrowserClient keeps one instance per page and uses PKCE by default.
export function createClient() {
  return createBrowserClient(env.supabaseUrl, env.supabaseKey)
}
