'use client'

import { createClient } from '@/lib/supabase/client'
import { rpcMessage } from '@/lib/messages'
import { DAILY_REWARD } from '@/lib/rewards'
import { Status, useRun } from './use-run'

type Props = { amount: number; currency: string; claimedToday: boolean }

// Once a day, by the server's (UTC) day. The server decides; this only shows where things stand.
export function DailyReward({ amount, currency, claimedToday }: Props) {
  const supabase = createClient()
  const { busy, error, info, run } = useRun()

  function claim() {
    run(async () => {
      // A fresh key per press: a press that is sent twice still pays once.
      const { error } = await supabase.rpc('claim_reward', { p_reward: DAILY_REWARD, p_key: crypto.randomUUID() })
      if (error) return rpcMessage(error)
    }, `${amount} ${currency} added.`)
  }

  return (
    <>
      {claimedToday ? (
        <p className="empty">You have today&rsquo;s reward. The next one is ready after midnight UTC.</p>
      ) : (
        <button type="button" disabled={busy} onClick={claim}>
          Claim {amount} {currency}
        </button>
      )}
      <Status error={error} info={info} />
    </>
  )
}
