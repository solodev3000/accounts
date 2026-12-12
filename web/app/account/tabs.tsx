'use client'

import { useEffect, useState, type ReactNode } from 'react'

export type Tab = {
  id: string
  label: string
  icon: ReactNode
  // A small number shown beside the label, hidden when zero.
  count?: number
  content: ReactNode
}

// Side navigation for the account page. Every panel stays mounted, so a form
// that is half filled in keeps its text when the player looks at another tab.
export function Tabs({ tabs, initial }: { tabs: Tab[]; initial: string }) {
  const [active, setActive] = useState(initial)

  // The open tab is kept in the address (#security) so a reload returns to it.
  useEffect(() => {
    const fromHash = window.location.hash.slice(1)
    if (fromHash !== initial && tabs.some((tab) => tab.id === fromHash)) setActive(fromHash)
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function open(id: string) {
    setActive(id)
    window.history.replaceState(null, '', `#${id}`)
  }

  return (
    <div className="shell">
      <nav className="tabs" role="tablist" aria-label="Account sections">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={tab.id === active}
            aria-controls={`panel-${tab.id}`}
            onClick={() => open(tab.id)}
          >
            {tab.icon}
            {tab.label}
            {tab.count ? <span className="count">{tab.count}</span> : null}
          </button>
        ))}
      </nav>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          className="panel"
          role="tabpanel"
          id={`panel-${tab.id}`}
          aria-labelledby={`tab-${tab.id}`}
          hidden={tab.id !== active}
        >
          {tab.content}
        </div>
      ))}
    </div>
  )
}
