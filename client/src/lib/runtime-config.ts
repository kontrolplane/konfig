// The controlplane URL the console talks to.
//
// `import.meta.env.VITE_API_URL` alone is the wrong shape for a self-hosted
// product: vite inlines it as a string literal at build time, so a built console
// is only valid for the one controlplane URL it was built against, and every
// deployment has to rebuild the frontend rather than pull a tag.
//
// So the build-time value becomes the fallback, and a host serving the built
// output can override it by defining the global below before the app bundle
// runs - an inline <script> in index.html, or a /config.js loaded ahead of it:
//
//   <script>window.__KONFIG_CONFIG__ = { apiUrl: 'https://konfig.example.com' }</script>
//
// Being an inline script, that is already in place by the time this module is
// first evaluated, which is why callers can read it at import time.
//
// There is no server-side half here on purpose: the console is a static bundle
// the browser runs, so there is exactly one place the controlplane is reached
// from and exactly one URL that has to be right.

export interface RuntimeConfig {
  // Browser-facing controlplane URL. Every fetch, link and EventSource in the
  // console is built from this.
  apiUrl: string
}

const WINDOW_KEY = '__KONFIG_CONFIG__'

const DEFAULT_API_URL = 'http://localhost:10720'

let cached: RuntimeConfig | null = null

// Cached because the config cannot change within the life of a page: it comes
// from the document, which is fixed once the page has loaded.
export function runtimeConfig(): RuntimeConfig {
  if (cached) return cached

  const injected = (globalThis as unknown as Record<string, unknown>)[WINDOW_KEY] as
    | Partial<RuntimeConfig>
    | undefined

  cached = {
    apiUrl: injected?.apiUrl || import.meta.env.VITE_API_URL || DEFAULT_API_URL,
  }

  return cached
}
