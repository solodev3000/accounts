import type { Metadata } from 'next'
import { Brand } from '@/app/ui/brand'
import { LegalLinks } from '@/app/ui/legal-links'

export const metadata: Metadata = {
  title: 'Terms · Monteworks',
  robots: { index: true, follow: true },
}

export default function TermsPage() {
  return (
    <main className="legal">
      <header className="topbar">
        <Brand label="Terms" />
      </header>
      <article className="card">
        <h1>Terms for Monteworks accounts</h1>
        <p className="muted">Last updated: 8 December 2026</p>

        <p>
          These terms cover your Monteworks account and the games and websites you use it with, such as Kill Comedy.
          Monteworks runs them. By making an account, or playing as a guest, you agree to these terms.
        </p>

        <h2>Your age</h2>
        <p>
          You must be at least 13. If the law where you live sets a higher age for agreeing to this yourself, you need a
          parent or guardian to agree for you. A game can have a higher age rating of its own, and that rating applies
          to that game.
        </p>

        <h2>Your account</h2>
        <ul>
          <li>Keep your password and sign-in codes to yourself. We will never ask you for them.</li>
          <li>
            A guest account lives only on the device it was made on. If you lose the device or clear its data, we can’t
            get that account back. Adding an email address keeps it safe.
          </li>
          <li>Don’t sell, buy or trade accounts.</li>
        </ul>

        <h2>Playing fair</h2>
        <p>Don’t:</p>
        <ul>
          <li>cheat, use exploits, or change the game or its messages to get an advantage,</li>
          <li>harass, threaten or pretend to be other people, or share anything illegal,</li>
          <li>use an offensive username or display name,</li>
          <li>try to get into other people’s accounts, or attack or overload our services.</li>
        </ul>
        <p>
          We can remove names, undo unfair gains, and ban or close accounts that break these rules. If you think we got
          it wrong, email us.
        </p>

        <h2>In-game money and items</h2>
        <p>
          Money, chips, diamonds and items in our games exist only in the games. They aren’t real money, they can’t be
          exchanged for real money or prizes, and they can’t be sold outside the games. The casino games are played only
          with in-game money.
        </p>

        <h2>Servers other people run</h2>
        <p>
          Some games let you join servers that we don’t run. The people who run them set their own rules and are
          responsible for them.
        </p>

        <h2>Changes and interruptions</h2>
        <p>
          Our games are still being worked on. We may change, reset or stop any part of them, and they may sometimes be
          offline or lose progress. We try to avoid it, but we can’t promise it won’t happen.
        </p>

        <h2>Deleting your account</h2>
        <p>
          You can delete your account at any time under <a href="/account#security">Sign-in &amp; security</a>. This
          erases it and everything in it straight away, and can’t be undone. Deleting a guest account is done from the
          game’s Account menu, or email us and we’ll help.
        </p>

        <h2>What we’re responsible for</h2>
        <p>
          Accounts, games and websites are provided as they are, without guarantees. As far as the law allows, we aren’t
          responsible for lost progress, lost in-game items or other indirect losses. Nothing here limits rights the law
          gives you that can’t be limited.
        </p>

        <h2>Changes to these terms</h2>
        <p>
          If these terms change, the date at the top changes with them. Using your account after a change means you
          accept it.
        </p>

        <h2>Contact</h2>
        <p>
          Email <a href="mailto:support@monteworks.com">support@monteworks.com</a>. What we do with your information is
          in the <a href="/privacy">privacy policy</a>.
        </p>
      </article>
      <p className="auth-foot">
        <LegalLinks />
      </p>
    </main>
  )
}
