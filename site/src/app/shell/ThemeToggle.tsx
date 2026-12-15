import { copy } from '@/copy'
import { cn } from '@/lib/cn'
import { toggleTheme, useTheme } from '@/lib/theme'

function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="4" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M10 1.5v2M10 16.5v2M1.5 10h2M16.5 10h2M3.9 3.9l1.4 1.4M14.7 14.7l1.4 1.4M3.9 16.1l1.4-1.4M14.7 5.3l1.4-1.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M16.5 12.5A7 7 0 0 1 7.5 3.5a7 7 0 1 0 9 9Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Light/dark toggle for the top navigation and the console rail. The first
 * visit follows the OS; clicking pins an explicit choice until the browser
 * storage is cleared. The icon shows where a click takes the user.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { dark } = useTheme()
  const label = dark ? copy.nav.themeToLight : copy.nav.themeToDark

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-bg-soft hover:text-ink',
        className,
      )}
    >
      {dark ? <SunIcon /> : <MoonIcon />}
    </button>
  )
}
