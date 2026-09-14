import { describe, expect, it } from 'vitest'

import { ApiError, TRANSPORT_STATUS } from '@/lib/api'
import {
  browseUrl,
  looksLikeAuthError,
  redactedRepo,
  syncFailureMessage,
  syncOutcomeMessage,
} from './repo'

// A token in a repository url is the one secret this page can be handed by the
// operator themselves, and GET /git-source answers the stored string to every
// member of the organisation. The controlplane already treats it as sensitive -
// the sync's audit detail leaves the repo url out for exactly this reason - and
// the console was rendering it twice, as text and as an href.
const TOKEN = 'ghp_0123456789abcdefghij'

describe('redactedRepo', () => {
  it('takes the credential out of an https url', () => {
    const redacted = redactedRepo(`https://x-access-token:${TOKEN}@github.com/org/config.git`)

    expect(redacted).not.toContain(TOKEN)
    expect(redacted).toBe('https://•••@github.com/org/config.git')
  })

  // GitHub accepts a token as the username with no password at all, so "there
  // is no colon, so this is only a username" is not a distinction that can be
  // made from here. The whole userinfo goes.
  it('takes out a userinfo with no colon in it', () => {
    expect(redactedRepo(`https://${TOKEN}@github.com/org/config.git`)).not.toContain(TOKEN)
    expect(redactedRepo('ssh://git@github.com/org/config.git')).toBe(
      'ssh://•••@github.com/org/config.git',
    )
  })

  it('leaves a url with no credential exactly as it is', () => {
    for (const repo of [
      'https://github.com/org/config.git',
      'git@github.com:org/config.git',
      '/srv/konfig/config',
      '',
    ]) {
      expect(redactedRepo(repo)).toBe(repo)
    }
  })
})

describe('browseUrl', () => {
  it('links an http remote, without its .git suffix', () => {
    expect(browseUrl('https://github.com/org/config.git')).toBe('https://github.com/org/config')
  })

  // The masked form is for reading; an href has to be a url, so here the
  // credential is dropped rather than replaced.
  it('never puts a credential in the href', () => {
    const url = browseUrl(`https://x-access-token:${TOKEN}@github.com/org/config.git`)

    expect(url).toBe('https://github.com/org/config')
    expect(url).not.toContain(TOKEN)
    expect(url).not.toContain('•')
  })

  it('gives no link to something it cannot browse', () => {
    expect(browseUrl('git@github.com:org/config.git')).toBeNull()
    expect(browseUrl('/srv/konfig/config')).toBeNull()
  })
})

describe('looksLikeAuthError', () => {
  it('spots the clone failures that mean "you need credentials"', () => {
    expect(looksLikeAuthError('remote: Repository not found.')).toBe(true)
    expect(looksLikeAuthError('fatal: could not read Username for https://github.com')).toBe(true)
    expect(looksLikeAuthError('konfig.hcl:12,3-9: Unsupported block type')).toBe(false)
  })
})

// Three failures, three fixes, and the console used to print one sentence for
// all of them.
describe('syncFailureMessage', () => {
  it('says that an unreachable controlplane never started a sync', () => {
    const message = syncFailureMessage(
      new ApiError(TRANSPORT_STATUS, 'Could not reach the controlplane.', { kind: 'transport' }),
    )

    // The handed sentence is kept as written (§7) and the operational fact is
    // added to it: there is nothing to undo, and the repository is not what to
    // check.
    expect(message).toContain('Could not reach the controlplane.')
    expect(message).toContain('the sync was not started')
  })

  // A sync git refused answers 502, and lib/api replaces every 5xx body with
  // "Something went wrong on our end" - which is about us, while the failure is
  // git's, and names nothing to look at. The real text is persisted on the
  // source and rendered under "last sync failed".
  it('points at the recorded git error instead of repeating a generic 5xx line', () => {
    const message = syncFailureMessage(new ApiError(502, 'Something went wrong on our end.'))

    expect(message).toContain('last sync failed')
    expect(message).not.toContain('on our end')
  })

  it('keeps a 4xx message verbatim', () => {
    expect(syncFailureMessage(new ApiError(404, 'no git source configured'))).toBe(
      'no git source configured',
    )
  })
})

// The endpoint answers `changed`, and it is the difference between "your fleet's
// configuration was just rewritten" and "the repo was already what we had".
describe('syncOutcomeMessage', () => {
  it('reports the two outcomes differently', () => {
    const changed = syncOutcomeMessage({ status: 'success', sha: '0123456789ab', changed: true })
    const unchanged = syncOutcomeMessage({ status: 'success', sha: '0123456789ab', changed: false })

    expect(changed).toBe('synced 0123456; configuration updated')
    expect(unchanged).toBe('synced 0123456; nothing changed')
    expect(changed).not.toBe(unchanged)
  })

  // An older controlplane does not send the field. Absent is unknown, and
  // unknown must not be reported as "nothing changed" - that is the one reading
  // an operator would act on by not looking any further.
  it('claims nothing when the field is absent', () => {
    const message = syncOutcomeMessage({ status: 'success', sha: '0123456789ab' })

    expect(message).toBe('synced 0123456')
    expect(message).not.toContain('nothing changed')
  })

  it('does not render a trailing empty sha', () => {
    expect(syncOutcomeMessage({ status: 'success', sha: '' })).toBe('synced')
  })
})
