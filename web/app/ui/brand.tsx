export function Brand({ label }: { label?: string }) {
  return (
    <span className="brand">
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
        <defs>
          <linearGradient id="brand-mark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#a78bfa" />
            <stop offset="1" stopColor="#6d28d9" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="9" fill="url(#brand-mark)" />
        <path
          d="M8.5 22V10.5l7.5 8 7.5-8V22"
          fill="none"
          stroke="#fff"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Monteworks
      {label && <small>{label}</small>}
    </span>
  )
}
