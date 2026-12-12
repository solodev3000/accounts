'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertIcon, CheckIcon } from '@/app/ui/icons'

// Shared busy / error / success handling for the small forms on the account page.
// The task returns an error message to show, or nothing on success.
export function useRun() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  async function run(task: () => Promise<string | void>, done = '') {
    if (busy) return
    setBusy(true)
    setError('')
    setInfo('')
    try {
      const problem = await task()
      if (problem) {
        setError(problem)
      } else {
        setInfo(done)
        router.refresh()
      }
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return { busy, error, info, run }
}

export function Status({ error, info }: { error: string; info: string }) {
  if (error) {
    return (
      <p className="notice error" role="alert">
        <AlertIcon size={16} />
        {error}
      </p>
    )
  }
  if (info) {
    return (
      <p className="notice ok" role="status">
        <CheckIcon size={16} />
        {info}
      </p>
    )
  }
  return null
}
