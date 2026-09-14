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
    Partial<RuntimeConfig> | undefined

  cached = {
    apiUrl:
      injectedUrl(injected?.apiUrl) || normalise(import.meta.env.VITE_API_URL) || DEFAULT_API_URL,
  }

  return cached
}

// The injected URL if it is usable, or '' so the caller falls through to the
// build-time value.
//
// This is the one input here that nobody type checks. The interface above says
// `string`, but `window.__KONFIG_CONFIG__` is written by a deployment - a
// mounted config.js, an init container, a helm template - and what arrives can
// be a number from a yaml that quoted nothing, or an object from a template
// nested one level too deep. Both used to pass straight through into every
// request URL, giving `42/agents` or `[object Object]/agents`: requests that
// fail as a network error and read on screen as "the controlplane is
// unreachable" rather than "this deployment is misconfigured", which sends
// whoever is on call to the wrong machine.
//
// It reports and falls back rather than throwing. A throw here runs during
// module evaluation - lib/api reads BASE_URL at import time - so it would white
// screen the console with no React mounted to say why, taking the settings and
// documentation pages an operator would use to diagnose it down with it. A
// console error naming the global and the file that sets it is diagnosable; a
// blank page is not.
function injectedUrl(value: unknown): string {
  if (value === undefined || value === null) return ''

  if (typeof value !== 'string') {
    console.error(
      `${WINDOW_KEY}.apiUrl must be a string, not ${typeof value}. check the config.js this deployment serves; falling back to the url this console was built with.`,
    )
    return ''
  }

  return normalise(value)
}

// A trailing slash is the ordinary copy-paste mistake, and lib/api composes
// `${apiUrl}${path}` with the path already leading with one - so it would build
// `https://konfig.example.com//agents`. Most servers forgive that; a proxy in
// front of one need not, and it also lands in the github-install and
// event-stream URLs that are handed out as real links. A relative value ('/api',
// for a console served by the same host that proxies the controlplane) is
// deliberately still allowed: same-origin is a legitimate deployment, so this
// normalises rather than demanding an absolute URL.
function normalise(value: string | undefined): string {
  return (value ?? '').trim().replace(/\/+$/, '')
}
