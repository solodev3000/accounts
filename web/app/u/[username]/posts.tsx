'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Status, useRun } from '@/app/account/use-run'
import { Avatar } from '@/app/ui/avatar'
import { PinIcon } from '@/app/ui/icons'
import {
  COMMENT_MAX,
  POST_MAX,
  POSTS_PER_PAGE,
  postedAt,
  profileProblem,
  shownName,
  type Comment,
  type Post,
  type Viewer,
} from '@/lib/profile'
import { previewPosts } from '@/lib/preview'
import { ReportButton } from './report'

type Props = {
  owner: { id: string; username: string; name: string; avatarUrl: string | null }
  // null when signed out
  viewerId: string | null
  viewer: Viewer | null
  posts: Post[]
  // The post kept at the top; it's in the list too, at its own time.
  pinned: Post | null
  // The owner is looking at their page as someone else: nothing here may act.
  preview?: boolean
}

// The owner's posts, newest first, with their friends' comments. What anyone may do here is
// decided by the database; the buttons only show what it will allow.
export function Posts({ owner, viewerId, viewer, posts: loaded, pinned, preview = false }: Props) {
  const supabase = createClient()
  const [posts, setPosts] = useState(loaded)
  const [more, setMore] = useState(loaded.length === POSTS_PER_PAGE)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState('')

  // A fresh first page from the server (after a post or comment) replaces the list.
  useEffect(() => {
    setPosts(loaded)
    setMore(loaded.length === POSTS_PER_PAGE)
  }, [loaded])

  async function older() {
    if (loading || posts.length === 0) return
    setLoading(true)
    setFailed('')
    const { data, error } = await supabase.rpc('profile_posts', {
      p_username: owner.username,
      p_before: posts[posts.length - 1].id,
    })
    const found = (data ?? []) as Post[]
    const next = preview ? await previewPosts(supabase, found, owner.id) : found
    setLoading(false)
    if (error || !data) return setFailed('Could not load older posts.')
    setPosts((shown) => [...shown, ...next])
    setMore(next.length === POSTS_PER_PAGE)
  }

  const isOwner = viewerId === owner.id
  const rest = pinned ? posts.filter((post) => post.id !== pinned.id) : posts

  return (
    <>
      {viewer?.can_post && <Composer />}
      {isOwner && viewer && !viewer.can_post && (
        <p className="notice error" style={{ marginTop: 0 }}>
          You can&rsquo;t post while you&rsquo;re banned from posting. Your account page says until when.
        </p>
      )}

      {rest.length === 0 && !pinned ? (
        <p className="empty">{isOwner ? 'Nothing posted yet. Say hello!' : 'Nothing posted yet.'}</p>
      ) : (
        <ul className="posts">
          {(pinned ? [pinned, ...rest] : rest).map((post) => (
            <PostItem
              key={post.id}
              post={post}
              owner={owner}
              viewerId={viewerId}
              viewer={viewer}
              pinned={post.id === pinned?.id}
              preview={preview}
            />
          ))}
        </ul>
      )}

      {failed && (
        <p className="notice error" role="alert">
          {failed}
        </p>
      )}
      {more && (
        <div style={{ marginTop: '1rem' }}>
          <button type="button" className="secondary small" disabled={loading} aria-busy={loading} onClick={older}>
            Older posts
          </button>
        </div>
      )}
    </>
  )
}

function Composer() {
  const supabase = createClient()
  const [body, setBody] = useState('')
  const { busy, error, info, run } = useRun()

  function onPost(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const { error } = await supabase.rpc('profile_post', { p_body: body })
      if (error) return profileProblem(error)
      setBody('')
    }, 'Posted.')
  }

  return (
    <form onSubmit={onPost} className="composer">
      <label>
        Post something
        <textarea
          name="post"
          rows={3}
          maxLength={POST_MAX}
          placeholder="What are you playing?"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <div className="row spread">
        <span className="muted small-text">
          {body.length}/{POST_MAX}
        </span>
        <button type="submit" className="small" disabled={busy || body.trim().length === 0} aria-busy={busy}>
          Post
        </button>
      </div>
      <Status error={error} info={info} />
    </form>
  )
}

function PostItem({
  post,
  owner,
  viewerId,
  viewer,
  pinned,
  preview,
}: {
  post: Post
  owner: Props['owner']
  viewerId: string | null
  viewer: Viewer | null
  pinned: boolean
  preview: boolean
}) {
  const supabase = createClient()
  const { busy, error, run } = useRun()
  const isOwner = viewerId === owner.id

  function remove() {
    if (!window.confirm('Delete this post and its comments?')) return
    run(async () => {
      const { error } = await supabase.rpc('profile_post_delete', { p_post: post.id })
      if (error) return profileProblem(error)
    })
  }

  function pin() {
    run(async () => {
      const { error } = await supabase.rpc('profile_pin_post', { p_post: pinned ? null : post.id })
      if (error) return profileProblem(error)
    })
  }

  return (
    <li className={pinned ? 'post pinned' : 'post'}>
      {pinned && (
        <span className="pinned-mark">
          <PinIcon size={14} />
          Pinned
        </span>
      )}
      <div className="post-head">
        <div className="item">
          <Avatar name={owner.name} seed={owner.id} url={owner.avatarUrl} />
          <div className="item-text">
            <span>{owner.name}</span>
            <span className="muted small-text">{postedAt(post.created_at)}</span>
          </div>
        </div>
        <span className="row" inert={preview}>
          {isOwner && (
            <>
              <button type="button" className="link quiet" disabled={busy} onClick={pin}>
                {pinned ? 'Unpin' : 'Pin to top'}
              </button>
              <button type="button" className="link quiet" disabled={busy} onClick={remove}>
                Delete
              </button>
            </>
          )}
          {viewer?.can_report && !isOwner && <ReportButton target={owner.id} kinds={['post']} item={post.id} />}
        </span>
      </div>
      <p className="post-body">{post.body}</p>
      <Status error={error} info="" />

      {(post.comments.length > 0 || viewer?.can_comment) && (
        <div className="comments">
          {post.comments.map((comment) => (
            <CommentItem key={comment.id} comment={comment} ownerId={owner.id} viewerId={viewerId} canReport={Boolean(viewer)} preview={preview} />
          ))}
          {viewer?.can_comment && (
            <div className="still" inert={preview}>
              <CommentForm post={post.id} />
            </div>
          )}
        </div>
      )}
    </li>
  )
}

export function CommentItem({
  comment,
  ownerId,
  viewerId,
  canReport,
  preview = false,
}: {
  comment: Comment
  ownerId: string
  viewerId: string | null
  canReport: boolean
  preview?: boolean
}) {
  const supabase = createClient()
  const { busy, error, run } = useRun()
  const name = shownName(comment.display_name, comment.username)
  const mine = viewerId === comment.user_id

  function remove() {
    run(async () => {
      const { error } = await supabase.rpc('profile_comment_delete', { p_comment: comment.id })
      if (error) return profileProblem(error)
    })
  }

  return (
    <div className="comment">
      <Avatar name={name} seed={comment.user_id} url={comment.avatar_url} />
      <div className="comment-text">
        <div className="comment-head">
          {comment.has_page && comment.username ? (
            <a href={`/u/${comment.username}`}>{name}</a>
          ) : (
            <strong>{name}</strong>
          )}
          <span className="muted small-text">{postedAt(comment.created_at)}</span>
          {(mine || viewerId === ownerId) && (
            <button type="button" className="link quiet" disabled={busy} onClick={remove}>
              Delete
            </button>
          )}
          {canReport && !mine && (
            <span className="still" inert={preview}>
              <ReportButton target={comment.user_id} kinds={['comment']} item={comment.id} />
            </span>
          )}
        </div>
        <p className="post-body">{comment.body}</p>
        <Status error={error} info="" />
      </div>
    </div>
  )
}

function CommentForm({ post }: { post: number }) {
  const supabase = createClient()
  const [body, setBody] = useState('')
  const { busy, error, run } = useRun()

  function onComment(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      const { error } = await supabase.rpc('profile_comment', { p_post: post, p_body: body })
      if (error) return profileProblem(error)
      setBody('')
    })
  }

  return (
    <form onSubmit={onComment} className="inline-form comment-form">
      <label>
        <span className="visually-hidden">Write a comment</span>
        <input
          name="comment"
          placeholder="Write a comment"
          autoComplete="off"
          maxLength={COMMENT_MAX}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <button type="submit" className="small" disabled={busy || body.trim().length === 0} aria-busy={busy}>
        Comment
      </button>
      <Status error={error} info="" />
    </form>
  )
}
