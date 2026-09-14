import { describe, expect, it } from 'vitest'
import { permalink } from '@/components/declared-in'

// The link has to point at the commit the fleet is running, and it has to
// refuse rather than guess: a wrong permalink sends an operator to edit the
// wrong thing, which is worse than showing a path with no link at all.
describe('permalink', () => {
  it('builds a commit-pinned url for the forges konfig clones', () => {
    expect(permalink('https://github.com/acme/config.git', 'a1b2c3d', 'profiles/web.hcl')).toBe(
      'https://github.com/acme/config/blob/a1b2c3d/profiles/web.hcl',
    )
    expect(permalink('https://gitlab.com/acme/config', 'sha', 'modules/nginx.hcl')).toBe(
      'https://gitlab.com/acme/config/blob/sha/modules/nginx.hcl',
    )
  })

  it('rewrites an ssh clone url, which is what most repos are cloned with', () => {
    expect(permalink('git@github.com:acme/config.git', 'sha', 'konfig.hcl')).toBe(
      'https://github.com/acme/config/blob/sha/konfig.hcl',
    )
  })

  // The cases with no link are a forge whose browse url shape is unknown, a local
  // path as the e2e and a development stack use, and nothing synced yet, where no
  // sha means no commit to pin to.
  it('gives no link rather than a wrong one', () => {
    expect(permalink('https://git.internal/acme/config', 'sha', 'x.hcl')).toBeUndefined()
    expect(permalink('/srv/config', 'sha', 'x.hcl')).toBeUndefined()
    expect(permalink('https://github.com/acme/config', '', 'x.hcl')).toBeUndefined()
    expect(permalink('https://github.com/acme/config', 'sha', '')).toBeUndefined()
  })

  // The other clone-url spellings an operator's `konfig.hcl` can hold. Each one
  // either produces a link that is right or produces none, and which of the two
  // is not obvious from the code - so it is pinned rather than left to be
  // rediscovered the next time somebody widens the normalisation.
  it('handles the remaining shapes a clone url arrives in', () => {
    // Self-hosted gitlab shares the /blob/<ref>/<path> shape, which is why the
    // rule is `gitlab.` rather than `gitlab.com`.
    expect(permalink('https://gitlab.acme.test/acme/config.git', 'sha', 'k.hcl')).toBe(
      'https://gitlab.acme.test/acme/config/blob/sha/k.hcl',
    )

    // ssh:// is a legitimate clone url and is not the `git@host:path` shape the
    // rewrite knows, so it gets no link. Worth stating: it looks supported.
    expect(permalink('ssh://git@github.com/acme/config.git', 'sha', 'k.hcl')).toBeUndefined()

    // `.git` is stripped once, from the end only - a repo whose *name* ends in
    // something git-ish must survive.
    expect(permalink('git@github.com:acme/config.git.git', 'sha', 'k.hcl')).toBe(
      'https://github.com/acme/config.git/blob/sha/k.hcl',
    )
    expect(permalink('https://github.com/acme/dotgithub', 'sha', 'k.hcl')).toBe(
      'https://github.com/acme/dotgithub/blob/sha/k.hcl',
    )

    // A scheme is compared case-sensitively, so a shouted url is refused rather
    // than turned into a link that does not resolve.
    expect(permalink('HTTPS://GITHUB.COM/acme/config', 'sha', 'k.hcl')).toBeUndefined()

    // Whitespace is not a repo. `!repo` does not catch it, and the http check is
    // what refuses it - so this pins the reason as much as the answer.
    expect(permalink('   ', 'sha', 'k.hcl')).toBeUndefined()

    // A nested path keeps its slashes: these are repo-relative paths, and the
    // forge url shape takes them verbatim.
    expect(permalink('https://github.com/acme/config', 'a1b2c3d', 'modules/nginx/main.hcl')).toBe(
      'https://github.com/acme/config/blob/a1b2c3d/modules/nginx/main.hcl',
    )
  })

  // The forge rule is about the *host*, and it used to be a substring match on
  // the whole url - so any url containing the word passed, and the link went
  // wherever the url actually pointed. The repo comes out of the org's git
  // source, so this is data somebody configured rather than an attack, but
  // "sends an operator to edit the wrong thing" is the one outcome this
  // function is written to refuse, and a host that merely mentions a forge is
  // not that forge.
  it('asks the host, not the url, whether it is a forge it knows', () => {
    expect(permalink('https://evil.test/github.com/acme/config', 'sha', 'k.hcl')).toBeUndefined()
    expect(permalink('https://evil.test/gitlab./acme/config', 'sha', 'k.hcl')).toBeUndefined()
    // Userinfo is the subtler spelling of the same trick: everything before the
    // `@` is a credential, and the host is what follows it.
    expect(permalink('https://github.com@evil.test/acme/config', 'sha', 'k.hcl')).toBeUndefined()
    // A github subdomain is still github, and a self-hosted gitlab still leads
    // with `gitlab.` - both keep their links.
    expect(permalink('https://www.github.com/acme/config', 'sha', 'k.hcl')).toBe(
      'https://www.github.com/acme/config/blob/sha/k.hcl',
    )
    // Starts with "http" and has no host to vouch for, so there is no link.
    expect(permalink('http://', 'sha', 'k.hcl')).toBeUndefined()
  })

  // A path is repo-relative and arrives from the git source, so it can hold the
  // two characters that end a url early. Unencoded, `#` makes the rest of the
  // path a fragment and `?` makes it a query, and the forge resolves the
  // shortened path instead - a link that opens the wrong file rather than
  // failing, which is the failure mode this whole row is supposed to prevent.
  it('encodes the path so a url-significant character cannot truncate the link', () => {
    expect(permalink('https://github.com/acme/config', 'sha', 'modules/a#b.hcl')).toBe(
      'https://github.com/acme/config/blob/sha/modules/a%23b.hcl',
    )
    expect(permalink('https://github.com/acme/config', 'sha', 'modules/a?b.hcl')).toBe(
      'https://github.com/acme/config/blob/sha/modules/a%3Fb.hcl',
    )
    expect(permalink('https://github.com/acme/config', 'sha', 'profiles/web tier.hcl')).toBe(
      'https://github.com/acme/config/blob/sha/profiles/web%20tier.hcl',
    )
  })
})
