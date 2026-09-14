// The forge-permalink logic behind DeclaredIn, in its own module.
//
// It lives here rather than beside the component because a module that exports
// both a component and a plain function loses fast refresh for every component
// in it - editing the row's markup meant a full page reload. `DeclaredIn.tsx`
// used to carry a comment saying the move was not worth it because "every
// consumer of this path" would have to be repointed; there is exactly one
// consumer, `lib/declared-in.test.ts`, so that reasoning was costing a refresh
// boundary to avoid a single import line.

// isForge decides whether a clone url points at something whose browse url is
// the /blob/<ref>/<path> shape, and it asks the *host* rather than the string.
//
// Testing the whole url - which `/github\.com|gitlab\./.test(base)` did - is a
// substring match against data an operator can set, so any url merely
// *containing* the word passed: `https://evil.test/github.com/x` was linked, and
// the link went to evil.test. That is precisely the outcome this function's own
// contract rules out ("anything else gets no link rather than a wrong one"), and
// a path is not a host no matter where the word appears in it.
//
// `gitlab.` is a prefix rather than an equality because a self-hosted GitLab is
// `gitlab.<company>.<tld>` and shares the same url shape; github is matched
// exactly, plus its subdomains, because github enterprise is served from a
// customer's own domain and cannot be recognised by name at all.
function isForge(host: string): boolean {
  return host === 'github.com' || host.endsWith('.github.com') || host.startsWith('gitlab.')
}

// permalink builds a forge URL for a path at a commit. GitHub and GitLab share
// the /blob/<ref>/<path> shape, which covers what konfig clones today; anything
// else gets no link rather than a wrong one.
//
// Normalise the clone URL: strip a trailing .git and an ssh-style prefix.
export function permalink(repo: string, sha: string, path: string): string | undefined {
  if (!repo || !sha || !path) return undefined

  let base = repo.replace(/\.git$/, '')
  const ssh = base.match(/^git@([^:]+):(.+)$/)
  if (ssh) base = `https://${ssh[1]}/${ssh[2]}`
  // Kept ahead of the parse, and kept case-sensitive: `new URL` accepts
  // `HTTPS://` and lowercases the scheme for us, so parsing first would start
  // linking shouted urls that this has always refused.
  if (!base.startsWith('http')) return undefined

  let host: string
  try {
    host = new URL(base).host
  } catch {
    // Starts with "http" and still will not parse ("http://", "https:/x"). No
    // host means nothing to vouch for, so there is no link to offer.
    return undefined
  }
  if (!isForge(host)) return undefined

  // Encoded per segment rather than with encodeURI, which leaves `#` and `?`
  // alone: a path holding either one truncates the url at the forge, so the
  // permalink silently resolves to a different file - or to the repo root - on
  // exactly the templated paths this row exists to make clickable. The slashes
  // are the url's own structure and survive.
  const location = path.split('/').map(encodeURIComponent).join('/')

  return `${base}/blob/${encodeURIComponent(sha)}/${location}`
}
