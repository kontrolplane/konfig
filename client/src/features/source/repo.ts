// What the git source's own strings mean, separately from how they render.
//
// The same reasoning as plan.ts next door: this page reports on the one
// repository that is the whole product's source of truth, so "what does this
// string say" and "is it safe to put on screen" are decisions worth testing
// without rendering anything.

import { isApiError, isTransportError } from '@/lib/api'

import { shortSha } from '@/features/source/plan'

// looksLikeAuthError spots the git clone failures that mean "you need
// credentials" (a private repo without an app, or a revoked one), so the UI can
// point the operator at the GitHub App setup instead of a raw git message.
export function looksLikeAuthError(error: string): boolean {
  return /authentication|could not read username|terminal prompts disabled|403|permission denied|repository not found/i.test(
    error,
  )
}

// The userinfo of a url: everything between the scheme and the `@` of the host.
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i

// A repository url with any embedded credential taken out of it.
//
// git accepts a credential in the url - `https://x-access-token:ghp_…@github.
// com/org/config.git` is how a token is passed without a helper - the
// controlplane stores the repo exactly as it was typed, and GET /git-source
// answers it to every member of the organisation, not only to a manager. The
// controlplane already treats that string as sensitive: the sync's audit record
// deliberately leaves the repo url out of its detail because "it can carry an
// embedded credential" (internal/controlplane/gitsync/gitsync.go). The console
// held the same string and put it on screen twice, once as text and once as an
// href - so a token pasted into the connect form was in the page source, in
// every screenshot of this page, and in a link an operator could follow into
// somebody else's tab.
//
// The whole userinfo goes, not just the part after a colon: GitHub accepts a
// token as the *username* with no password at all, so "there is no colon, so
// this is only a username" is not a distinction that can be made safely from
// here. It costs the display of `git@` on an ssh url, which is a convention and
// not information.
//
// Rejected: replacing the url with a "configured" line, which would take away
// the one fact this page exists to state. Rejected: dropping the userinfo
// silently, because `https://github.com/org/config.git` would then be a url an
// operator copies and cannot clone with.
export function redactedRepo(repo: string): string {
  return repo.replace(USERINFO, '$1•••@')
}

// A browsable url for the repo, when it is one we can link to. A local path or
// an ssh remote gets no link rather than a broken one.
//
// The credential is removed rather than masked here: this value goes in an
// `href`, and `•••` in the userinfo is not a url. A forge that needs a
// credential to show a repository will ask for the operator's own session,
// which is the right thing to happen in their browser.
export function browseUrl(repo: string): string | null {
  if (!/^https?:\/\//i.test(repo)) return null
  return repo.replace(USERINFO, '$1').replace(/\.git$/, '')
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback

// What to tell the operator when a sync did not finish.
//
// Three different fixes hide behind one failed click, so they get three
// sentences rather than "sync failed".
//
// A transport failure means the request never reached the controlplane, so no
// sync was started and the repository is not the thing to check. lib/api's own
// sentence already names the controlplane and is kept as written; what is added
// is the one fact it cannot know - that nothing happened.
//
// A 502 is git's failure rather than ours: a rejected credential, a forge that
// did not answer, a konfig.hcl that will not parse. lib/api replaces every 5xx
// body with a generic "something went wrong on our end", correctly - a 5xx body
// can leak internals - which leaves the toast naming nothing to check. The
// controlplane persists git's own message on the source before it answers, so
// the page has the real text one refetch later: point at it instead of
// repeating a placeholder. (That is also why the sync invalidates the source on
// failure and not only on success.)
//
// Anything else is a 4xx, which is the API's own sentence and is kept verbatim.
export function syncFailureMessage(error: unknown): string {
  if (isTransportError(error))
    return `${errorMessage(error, 'sync failed')} the sync was not started.`
  if (isApiError(error) && error.kind === 'server') {
    return 'the sync failed. the error git reported is under "last sync failed" below.'
  }
  return errorMessage(error, 'sync failed')
}

// What to say when a sync finished.
//
// The endpoint answers {"status":"success","sha":…,"changed":true|false}, and
// `changed` is the difference between "the fleet's configuration was rewritten"
// and "the repo was already what the controlplane had" - which is most of what
// an operator learns from clicking sync, and the console was throwing it away.
//
// It is read off the response defensively rather than declared, because the
// typed signature in lib/api predates the field (`{ status, sha }`) and
// widening it is an edit to a file other agents hold. An absent field reports
// as a plain "synced" and never as "nothing changed": an older controlplane
// that does not send it must not have "no drift" put in its mouth.
export function syncOutcomeMessage(result: unknown): string {
  const sha = readString(result, 'sha')
  const synced = sha ? `synced ${shortSha(sha)}` : 'synced'

  const changed = readBoolean(result, 'changed')
  if (changed === true) return `${synced}; configuration updated`
  if (changed === false) return `${synced}; nothing changed`
  return synced
}

function readString(value: unknown, field: string): string {
  const raw = read(value, field)
  return typeof raw === 'string' ? raw : ''
}

function readBoolean(value: unknown, field: string): boolean | undefined {
  const raw = read(value, field)
  return typeof raw === 'boolean' ? raw : undefined
}

function read(value: unknown, field: string): unknown {
  return value && typeof value === 'object' && field in value
    ? (value as Record<string, unknown>)[field]
    : undefined
}
