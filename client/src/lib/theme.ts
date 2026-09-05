// Theme preference, persisted per-browser in localStorage and applied as the
// `dark` class on <html> (shadcn's dark-mode hook). Default is dark.
export type Theme = 'light' | 'dark' | 'system'

const KEY = 'theme'

export function getTheme(): Theme {
  const stored = localStorage.getItem(KEY)
  return stored === 'light' || stored === 'system' ? stored : 'dark'
}

export function applyTheme(theme: Theme): void {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const dark = theme === 'dark' || (theme === 'system' && prefersDark)
  document.documentElement.classList.toggle('dark', dark)
}

export function setTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme)
  applyTheme(theme)
}
