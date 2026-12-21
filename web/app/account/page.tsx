import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { realEmail } from '@/lib/account'
import { loginPath } from '@/lib/paths'
import { ProfileForm } from './profile-form'
import { PublicProfile } from './public-profile'
import { PictureForm } from './picture-form'
import { BioForm } from './bio-form'
import { Badges } from './badges'
import { PreviewCard, ProfileDraft } from './preview-card'
import { EmailForm } from './email-form'
import { PasswordForm } from './password-form'
import { Identities } from './identities'
import { Friends, type Friend } from './friends'
import { FriendsBoard, type Board } from './friends-board'
import { DailyReward } from './daily-reward'
import { DAILY_REWARD } from '@/lib/rewards'
import { Devices, type Device } from './devices'
import { Bans, type Ban } from './bans'
import { Blocked, type BlockedPlayer } from './blocked'
import { DownloadData } from './download-data'
import { DeleteAccount } from './delete-account'
import { SignOutButton } from './sign-out'
import { Tabs } from './tabs'
import { Brand } from '@/app/ui/brand'
import { Avatar } from '@/app/ui/avatar'
import { Backdrop } from '@/app/ui/marquee'
import { LegalLinks } from '@/app/ui/legal-links'
import { AlertIcon, FriendsIcon, MailIcon, ShieldIcon, UserIcon, WalletIcon } from '@/app/ui/icons'
import { lightOf, readDesign, sceneOf, type GameCard, type SavedDesign } from '@/lib/design'
import { PROFILE_BAN_PRODUCT, type Badge, type ProfilePicture, type Visibility } from '@/lib/profile'

type Named = { id: string; name: string }
type Wallet = { currency_id: string; balance: number }
type Entitlement = { sku_id: string; source: string; granted_at: string; skus: { name: string } | null }
type LedgerRow = {
  id: number
  currency_id: string
  delta: number
  balance_after: number
  reason: string
  created_at: string
}
type UnlockRule = { id: number; sku_id: string; requires_product: string | null; requires_sku: string | null }
type PlatformLink = { platform: string; platform_user_id: string; linked_at: string }
type MyProfile = {
  picture: string | null
  avatar_url: string | null
  bio: string
  visibility: Visibility
  design: SavedDesign
  badges: Badge[]
  banned_until: string | null
}

const number = new Intl.NumberFormat('en-US')
const joined = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

function Card({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h2>{title}</h2>
        {text && <p className="muted">{text}</p>}
      </header>
      {children}
    </section>
  )
}

function names(rows: Named[] | null): Record<string, string> {
  return Object.fromEntries((rows ?? []).map((row) => [row.id, row.name]))
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>
}) {
  const supabase = await createClient()
  // getUser asks the Auth server, so the email and identities shown are current.
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect(loginPath('/account'))

  // Hands over anything the player has earned since last time (see unlock_rules), so the lists
  // below already include it. Nothing new is the usual answer, and a failure only delays it.
  await supabase.rpc('claim_unlocks')

  // The server's day is a UTC day; so is this.
  const today = new Date().toISOString().slice(0, 10)

  const [profile, links, currencies, products, wallets, entitlements, ledger, friends, blocks, boards, reward, claims, sessions, rules, skus, bans, admin, mine, pictures] = await Promise.all([
    supabase.from('profiles').select('username, display_name, created_at').eq('id', user.id).maybeSingle(),
    supabase.from('platform_links').select('platform, platform_user_id, linked_at').eq('user_id', user.id),
    supabase.from('currencies').select('id, name'),
    supabase.from('products').select('id, name'),
    supabase.from('wallets').select('currency_id, balance').eq('user_id', user.id).order('currency_id'),
    supabase
      .from('entitlements')
      .select('sku_id, source, granted_at, skus(name)')
      .eq('user_id', user.id)
      .order('granted_at', { ascending: false }),
    supabase
      .from('ledger')
      .select('id, currency_id, delta, balance_after, reason, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(20),
    supabase.rpc('friends_list'),
    supabase.from('blocks').select('blocked').eq('blocker', user.id).order('created_at', { ascending: false }),
    supabase.from('leaderboards').select('id, name, product_id').order('product_id').order('name'),
    supabase.from('rewards').select('amount, currency_id').eq('id', DAILY_REWARD).eq('active', true).maybeSingle(),
    supabase
      .from('reward_claims')
      .select('id')
      .eq('user_id', user.id)
      .eq('reward_id', DAILY_REWARD)
      .gte('claimed_at', `${today}T00:00:00Z`)
      .limit(1),
    supabase.rpc('sessions_list'),
    supabase.from('unlock_rules').select('id, sku_id, requires_product, requires_sku').eq('active', true).order('id'),
    supabase.from('skus').select('id, name'),
    supabase.rpc('my_bans'),
    supabase.rpc('is_admin'),
    supabase.rpc('my_profile'),
    supabase.from('profile_pictures').select('id, name, grp').eq('active', true).order('sort'),
  ])

  const blockedIds = (blocks.data ?? []).map((row) => row.blocked as string)
  // Their own page, for the look of it: which game leads it decides its light and backdrop.
  const [blocked, onPage] = await Promise.all([
    blockedIds.length
      ? supabase.from('profiles').select('id, username, display_name').in('id', blockedIds)
      : { data: [], error: null },
    profile.data?.username
      ? supabase.rpc('public_profile', { p_username: profile.data.username })
      : { data: null, error: null },
  ])
  const show = onPage.data as { spotlight: string | null; games: GameCard[] } | null
  const blockedRows = (blocked.data ?? []) as BlockedPlayer[]

  const email = realEmail(user.email)
  const pendingEmail = realEmail(user.new_email)
  const currencyNames = names(currencies.data as Named[] | null)
  const productNames = names(products.data as Named[] | null)
  const walletRows = (wallets.data ?? []) as Wallet[]
  const entitlementRows = (entitlements.data ?? []) as unknown as Entitlement[]
  const ledgerRows = (ledger.data ?? []) as LedgerRow[]
  const steam = ((links.data ?? []) as PlatformLink[]).find((link) => link.platform === 'steam')
  const linkFailed = typeof (await searchParams).error === 'string'

  const friendRows = (friends.data ?? []) as Friend[]
  const requests = friendRows.filter((friend) => friend.status === 'incoming').length
  const username = profile.data?.username ?? ''
  const displayName = profile.data?.display_name ?? ''
  const shownName = displayName || username || email || 'Player'
  const details = [username && `@${username}`, email !== shownName && email].filter(Boolean)
  const page = (mine.data ?? null) as MyProfile | null
  const postingBanned = Boolean(page?.banned_until)
  const design = readDesign(page?.design)
  const lead = show?.games.find((game) => game.id === show.spotlight) ?? null
  const light = lightOf(design, lead)
  const scene = sceneOf(design, lead)

  const profileForms = (
    <>
      <Card title="Profile" text="How other players see you in games and friend lists.">
        <ProfileForm userId={user.id} username={username} displayName={displayName} />
      </Card>

      {!user.is_anonymous && page && (
        <>
          <Card title="Your page" text="A page about you, with your posts. Choose who can open it.">
            <PublicProfile userId={user.id} username={username} visibility={page.visibility} />
          </Card>

          <Card title="Picture and bio" text="Your picture shows wherever your name does. Your bio shows on your page.">
            <PictureForm
              userId={user.id}
              name={shownName}
              picture={page.picture}
              pictures={(pictures.data ?? []) as ProfilePicture[]}
              banned={postingBanned}
            />
            <div style={{ marginTop: '1.25rem' }}>
              <BioForm bio={page.bio} banned={postingBanned} />
            </div>
          </Card>

          {page.badges.length > 0 && (
            <Card title="Badges" text="Things you unlocked by playing. Each shows on your page unless you hide it.">
              <Badges badges={page.badges} />
            </Card>
          )}
        </>
      )}
    </>
  )

  // Guests have no page, so nothing to preview.
  const profileTab =
    !user.is_anonymous && page ? (
      <ProfileDraft>
        <div className="with-preview">
          <PreviewCard
            userId={user.id}
            username={username}
            displayName={displayName}
            bio={page.bio}
            avatarUrl={page.avatar_url}
            badges={page.badges}
            visibility={page.visibility}
            design={design}
            light={light}
            scene={scene}
            rank={design.numbers ? (lead?.career?.name ?? null) : null}
            joined={profile.data?.created_at ? joined.format(new Date(profile.data.created_at)) : null}
          />
          <div>{profileForms}</div>
        </div>
      </ProfileDraft>
    ) : (
      profileForms
    )

  const securityTab = (
    <>
      <Card title="Email" text="Used for sign-in codes and account recovery.">
        <div className="item" style={{ marginBottom: '1rem' }}>
          <span className="item-icon">
            <MailIcon />
          </span>
          <div className="item-text">
            {email ? <span>{email}</span> : <span className="muted">No email set.</span>}
          </div>
        </div>
        <EmailForm email={email} pendingEmail={pendingEmail} />
      </Card>

      <Card title="Password" text="Optional. You can always sign in with an email code instead.">
        {email ? <PasswordForm /> : <p className="empty">Add an email first to sign in with a password.</p>}
      </Card>

      <Card title="Sign-in methods" text="The ways you can get into this account.">
        {linkFailed && (
          <p className="notice error" role="alert" style={{ margin: '0 0 1rem' }}>
            <AlertIcon size={16} />
            Could not link that sign-in method. It may belong to another account.
          </p>
        )}
        <Identities identities={user.identities ?? []} steam={steam ?? null} />
      </Card>

      <Card title="Where you're signed in" text="Every game, site and browser using this account right now.">
        {sessions.error ? (
          <p className="notice error" style={{ margin: 0 }}>
            <AlertIcon size={16} />
            Could not load your devices.
          </p>
        ) : (
          <Devices devices={(sessions.data ?? []) as Device[]} productNames={productNames} />
        )}
      </Card>

      <Card title="Your data" text="A copy of everything this account holds, as one file you can open in any text editor.">
        <DownloadData />
      </Card>

      <Card title="Delete account" text="Erase this account and everything in it, for good.">
        <DeleteAccount email={email} />
      </Card>
    </>
  )

  const skuNames = names(skus.data as Named[] | null)
  const ownedSkus = new Set(entitlementRows.map((item) => item.sku_id))
  const unlockRules = (rules.data ?? []) as UnlockRule[]
  // "Play Tomato Toss", "Own Tomato Hat", or both.
  const needs = (rule: UnlockRule) =>
    [
      rule.requires_product && `Play ${productNames[rule.requires_product] ?? rule.requires_product}`,
      rule.requires_sku && `Own ${skuNames[rule.requires_sku] ?? rule.requires_sku}`,
    ]
      .filter(Boolean)
      .join(' and ')

  const dailyReward = reward.data as { amount: number; currency_id: string } | null
  // Unknown (the read failed) counts as claimed: the button would only fail.
  const claimedToday = Boolean(claims.error) || (claims.data ?? []).length > 0

  const walletTab = (
    <>
      {dailyReward && (
        <Card title="Daily reward" text="Yours once a day, just for stopping by.">
          <DailyReward
            amount={dailyReward.amount}
            currency={currencyNames[dailyReward.currency_id] ?? dailyReward.currency_id}
            claimedToday={claimedToday}
          />
        </Card>
      )}

      <Card title="Wallet" text="Your balances across every game.">
        {walletRows.length === 0 ? (
          <p className="empty">No balances yet.</p>
        ) : (
          <div className="tiles">
            {walletRows.map((wallet) => (
              <div className="tile" key={wallet.currency_id}>
                <span>{currencyNames[wallet.currency_id] ?? wallet.currency_id}</span>
                <strong>{number.format(wallet.balance)}</strong>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Owned" text="Items and unlocks on this account.">
        {entitlementRows.length === 0 ? (
          <p className="empty">Nothing owned yet.</p>
        ) : (
          <ul className="list">
            {entitlementRows.map((item) => (
              <li key={item.sku_id}>
                <span>{item.skus?.name ?? item.sku_id}</span>
                <span className="muted">{item.granted_at.slice(0, 10)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {unlockRules.length > 0 && (
        <Card title="Unlocks" text="Things you get in one game for playing another.">
          <ul className="list">
            {unlockRules.map((rule) => (
              <li key={rule.id}>
                <div className="item">
                  <div className="item-text">
                    <span>{skuNames[rule.sku_id] ?? rule.sku_id}</span>
                    <span className="muted">{needs(rule)}</span>
                  </div>
                </div>
                <span className={ownedSkus.has(rule.sku_id) ? 'badge' : 'badge neutral'}>
                  {ownedSkus.has(rule.sku_id) ? 'Unlocked' : 'Locked'}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Recent activity" text="The last 20 changes to your balances.">
        {ledgerRows.length === 0 ? (
          <p className="empty">No activity yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Currency</th>
                  <th className="num">Change</th>
                  <th className="num">Balance</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.created_at.slice(0, 16).replace('T', ' ')}</td>
                    <td>{currencyNames[row.currency_id] ?? row.currency_id}</td>
                    <td className={row.delta > 0 ? 'num gain' : row.delta < 0 ? 'num loss' : 'num'}>
                      {row.delta > 0 ? '+' : ''}
                      {number.format(row.delta)}
                    </td>
                    <td className="num">{number.format(row.balance_after)}</td>
                    <td>{row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  )

  const friendsTab = (
    <>
      <Card title="Friends" text="Add players by username to see when they are online.">
        {friends.error ? (
          <p className="notice error" style={{ margin: 0 }}>
            <AlertIcon size={16} />
            Could not load friends.
          </p>
        ) : (
          <Friends friends={friendRows} productNames={productNames} />
        )}
      </Card>

      <Card title="Friends leaderboard" text="How you rank against your friends in each game.">
        <FriendsBoard boards={(boards.data ?? []) as Board[]} productNames={productNames} userId={user.id} />
      </Card>

      <Card title="Blocked players" text="They can't send you friend requests.">
        {blocks.error || blocked.error ? (
          <p className="notice error" style={{ margin: 0 }}>
            <AlertIcon size={16} />
            Could not load blocked players.
          </p>
        ) : (
          <Blocked players={blockedRows} userId={user.id} />
        )}
      </Card>
    </>
  )

  return (
    <main className="account">
      <header className="topbar">
        <Brand label="Account" />
        <span className="row">
          {admin.data === true && <a href="/admin">Admin</a>}
          <SignOutButton className="secondary small" icon />
        </span>
      </header>

      <section className="hero lit">
        <Backdrop scene={scene} dim={design.dim} light={light} />
        <Avatar name={shownName} seed={user.id} url={page?.avatar_url} large />
        <div className="hero-text">
          <h1>{shownName}</h1>
          {details.length > 0 && <p className="muted">{details.join(' · ')}</p>}
        </div>
        {walletRows.length > 0 && (
          <div className="chips">
            {walletRows.map((wallet) => (
              <span className="chip" key={wallet.currency_id}>
                {currencyNames[wallet.currency_id] ?? wallet.currency_id}
                <strong>{number.format(wallet.balance)}</strong>
              </span>
            ))}
          </div>
        )}
      </section>

      {((bans.data ?? []) as Ban[]).length > 0 && (
        <Card title="You are banned" text="Bans end on their own, at the time shown.">
          <Bans bans={(bans.data ?? []) as Ban[]} productNames={productNames} profileBan={PROFILE_BAN_PRODUCT} />
        </Card>
      )}

      <Tabs
        initial={linkFailed ? 'security' : 'profile'}
        tabs={[
          { id: 'profile', label: 'Profile', icon: <UserIcon />, content: profileTab },
          { id: 'security', label: 'Sign-in & security', icon: <ShieldIcon />, content: securityTab },
          {
            id: 'wallet',
            label: 'Wallet & items',
            icon: <WalletIcon />,
            count: dailyReward && !claimedToday ? 1 : 0,
            content: walletTab,
          },
          { id: 'friends', label: 'Friends', icon: <FriendsIcon />, count: requests, content: friendsTab },
        ]}
      />
      <p className="auth-foot">
        <LegalLinks />
      </p>
    </main>
  )
}
