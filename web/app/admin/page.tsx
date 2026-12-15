import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { loginPath } from '@/lib/paths'
import { Brand } from '@/app/ui/brand'
import { AdminConsole, type Overview } from './console'
import { PROFILE_BAN_PRODUCT } from '@/lib/profile'

// The owner's page. Who may open it is decided by the database (is_admin(), the admins table);
// to everyone else it doesn't exist. Every action is a database function that checks again.

export const metadata: Metadata = {
  title: 'Admin · Monteworks',
  robots: { index: false, follow: false },
}

type Named = { id: string; name: string }

export default async function AdminPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect(loginPath('/admin'))

  const { data: admin } = await supabase.rpc('is_admin')
  if (admin !== true) notFound()

  const [overview, products, currencies, skus] = await Promise.all([
    supabase.rpc('admin_overview'),
    supabase.from('products').select('id, name').eq('is_website', false).order('name'),
    supabase.from('currencies').select('id, name').order('name'),
    supabase.from('skus').select('id, name').order('name'),
  ])
  if (overview.error || !overview.data) throw new Error('Could not load the admin page.')

  // A ban from the website itself is a posting ban: no posts, comments, picture, bio or name changes.
  const postingBan: Named = { id: PROFILE_BAN_PRODUCT, name: 'Posting on their page' }

  return (
    <main className="account">
      <header className="topbar">
        <Brand label="Admin" />
        <a href="/account">Your account</a>
      </header>
      <AdminConsole
        overview={overview.data as Overview}
        products={[...((products.data ?? []) as Named[]), postingBan]}
        currencies={(currencies.data ?? []) as Named[]}
        skus={(skus.data ?? []) as Named[]}
      />
    </main>
  )
}
