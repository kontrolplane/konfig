import logoUrl from '@/assets/logo-white-no-border.png'

// konfig white mark (no border) + lowercase mono wordmark.
export function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-mono tracking-tight ${className}`}>
      <img src={logoUrl} alt="" className="h-5 w-auto" />
      konfig
    </span>
  )
}
