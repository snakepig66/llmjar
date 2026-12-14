import { useSyncExternalStore } from 'react'

/**
 * Theme preference: 'system' follows the OS, 'light'/'dark' are explicit
 * overrides. The resolved theme is a single `dark` class on <html>; every
 * token-backed utility and component override keys off it. index.html carries
 * an inline boot script with the same storage key so the class is applied
 * before first paint.
 */
export type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'llmjar-theme'

const listeners = new Set<() => void>()

function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    // Storage can be blocked in private modes; system is the safe default.
  }
  return 'system'
}

function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function resolveDark(preference: ThemePreference): boolean {
  if (preference === 'dark') return true
  if (preference === 'light') return false
  return systemPrefersDark()
}

function applyDarkClass(dark: boolean): void {
  document.documentElement.classList.toggle('dark', dark)
}

export function getThemePreference(): ThemePreference {
  return readPreference()
}

export function isDarkTheme(): boolean {
  return resolveDark(readPreference())
}

export function setThemePreference(next: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // A blocked write still applies the theme for this session.
  }
  applyDarkClass(resolveDark(next))
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const onSystemChange = () => {
    if (readPreference() === 'system') {
      applyDarkClass(systemPrefersDark())
      listener()
    }
  }
  media.addEventListener('change', onSystemChange)
  return () => {
    listeners.delete(listener)
    media.removeEventListener('change', onSystemChange)
  }
}

function snapshot(): string {
  return `${readPreference()}:${resolveDark(readPreference())}`
}

/** Reactive theme state for the nav toggle: preference plus resolved mode. */
export function useTheme(): { preference: ThemePreference; dark: boolean } {
  const value = useSyncExternalStore(subscribe, snapshot)
  const [preference, resolved] = value.split(':')
  return {
    preference: preference as ThemePreference,
    dark: resolved === 'true',
  }
}

/** Toggle between explicit light and dark. Called from the nav button. */
export function toggleTheme(): void {
  setThemePreference(isDarkTheme() ? 'light' : 'dark')
}

/**
 * Resolve a --color-* design token to its computed value. Canvas renderers
 * (ECharts) cannot follow CSS variables on their own, so charts read tokens
 * through this helper when they (re)initialise.
 */
export function readTokenColor(token: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  return value || fallback
}
