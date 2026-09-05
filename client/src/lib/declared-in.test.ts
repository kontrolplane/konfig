import { describe, expect, it } from 'vitest'
import { permalink } from '@/components/DeclaredIn'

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
})
