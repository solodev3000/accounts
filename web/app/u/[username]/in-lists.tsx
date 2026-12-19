import { Person, type Friend } from '@/app/account/friends'
import { EntryRow } from '@/app/account/friends-board'
import { canOpen } from '@/lib/preview'
import type { Visibility } from '@/lib/profile'
import { CommentItem } from './posts'

type Props = {
  player: {
    id: string
    username: string
    display_name: string | null
    avatar_url: string | null
    visibility: Visibility
    online: boolean
  }
  // "In Kill Comedy", "Online" or "Offline"
  status: string
  ranks: { leaderboard: string; name: string; product: string; score: number; rank: number }[]
}

// The owner's name and picture in the places they show outside the page, drawn with the same
// pieces those places use.
export function InLists({ player, status, ranks }: Props) {
  const { id, username, display_name, avatar_url, visibility, online } = player
  const toFriends = canOpen(visibility, 'friend')
  const friend: Friend = {
    user_id: id,
    username,
    display_name,
    avatar_url,
    status: 'accepted',
    online,
    current_product: null,
    last_seen_at: null,
    has_page: toFriends,
  }
  const toAnyone = canOpen(visibility, 'stranger')

  return (
    <>
      <section className="card">
        <header className="card-head">
          <h2>Friend lists</h2>
          <p className="muted">
            Friends also see which game you&rsquo;re in, or when you were last seen.
          </p>
        </header>
        <ul className="list" inert>
          <li>
            <Person friend={friend} detail={status} online={online} />
          </li>
        </ul>
      </section>

      <section className="card">
        <header className="card-head">
          <h2>Friend requests</h2>
          <p className="muted">What someone gets when you ask to be friends.</p>
        </header>
        <ul className="list" inert>
          <li>
            <Person friend={{ ...friend, status: 'incoming', has_page: toAnyone }} detail="Wants to be friends" />
            <span className="row">
              <button type="button" className="small">
                Accept
              </button>
              <button type="button" className="secondary small">
                Decline
              </button>
            </span>
          </li>
        </ul>
      </section>

      <section className="card">
        <header className="card-head">
          <h2>Leaderboards</h2>
          <p className="muted">Your places show here even when your page is private.</p>
        </header>
        {ranks.length === 0 ? (
          <p className="empty">You&rsquo;re not on a leaderboard yet.</p>
        ) : (
          ranks.map((rank) => (
            <div key={rank.leaderboard} inert>
              <h3 className="subhead">
                {rank.product}: {rank.name}
              </h3>
              <ul className="list">
                <EntryRow
                  entry={{
                    rank: rank.rank,
                    user_id: id,
                    username,
                    display_name,
                    avatar_url,
                    score: rank.score,
                    has_page: toAnyone,
                  }}
                />
              </ul>
            </div>
          ))
        )}
      </section>

      <section className="card">
        <header className="card-head">
          <h2>Comments</h2>
          <p className="muted">On a friend&rsquo;s post, with a made-up comment.</p>
        </header>
        <div className="comments" inert>
          <CommentItem
            comment={{
              id: 0,
              user_id: id,
              username,
              display_name,
              avatar_url,
              body: 'See you in there tonight!',
              created_at: new Date().toISOString(),
              has_page: toFriends,
            }}
            ownerId=""
            viewerId={null}
            canReport
          />
        </div>
      </section>
    </>
  )
}
