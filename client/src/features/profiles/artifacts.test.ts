import { describe, expect, it } from 'vitest'

import { artifactUses } from './profiles'

// artifactUses answers the one question the file store cannot answer about
// itself: is this artifact reachable, and from where. The store is addressed by
// name rather than by path, so the only record of a use is the text
// `konfig://<name>` sitting inside a profile or module document - which means
// this is substring matching over HCL, and substring matching over names is
// exactly where a wrong answer is cheap to write and expensive to notice.
//
// Both directions of wrong matter and they are not symmetric. A false positive
// ("2 uses") tells an operator an artifact is load-bearing and stops them
// deleting a leftover; a false negative ("0 uses") is the console inviting them
// to delete something a converge will fail without. The prefix cases below are
// the ones that produce either.

const profile = (name: string, document: string) => ({ id: `p-${name}`, name, document })
const module = (name: string, document: string) => ({ id: `m-${name}`, name, document })

describe('finding what references an artifact', () => {
  it('names the profiles and modules that pull it, in that order', () => {
    const uses = artifactUses(
      'motd',
      [
        profile('base', 'file "motd" { source = "konfig://motd" }'),
        profile('web', 'file "nginx" { source = "konfig://nginx.conf" }'),
      ],
      [module('greeting', 'file "banner" { source = "konfig://motd" }')],
    )

    // Profiles first, then modules: the list is read out into a tooltip as
    // "profile base, module greeting", and an order that shuffled between
    // renders would make the same artifact read differently each time.
    expect(uses).toEqual([
      { kind: 'profile', id: 'p-base', name: 'base' },
      { kind: 'module', id: 'm-greeting', name: 'greeting' },
    ])
  })

  it('reports nothing for an artifact no document mentions', () => {
    const uses = artifactUses(
      'orphan.conf',
      [profile('base', 'file "motd" { source = "konfig://motd" }')],
      [],
    )

    expect(uses).toEqual([])
  })

  // The whole reason the matcher walks the document rather than calling
  // includes(): `konfig://motd` is a prefix of `konfig://motd.bak`, so a plain
  // substring test reports the shorter artifact as used by a document that only
  // ever names the longer one. That is a delete button the console refuses to
  // offer for a file nothing references.
  it('does not read a longer artifact name as a use of the shorter one', () => {
    const uses = artifactUses(
      'motd',
      [profile('base', 'file "motd" { source = "konfig://motd.bak" }')],
      [],
    )

    expect(uses).toEqual([])
  })

  // The mirror of the case above, and the one a naive "next character must be a
  // quote" fix breaks: the reference genuinely ends here, and the document just
  // happens to carry the longer name somewhere else. Scanning has to continue
  // past the first non-terminating hit rather than giving up on it.
  it('still finds the real use when a near-miss comes first', () => {
    const uses = artifactUses(
      'motd',
      [
        profile(
          'base',
          'file "a" { source = "konfig://motd.bak" }\nfile "b" { source = "konfig://motd" }',
        ),
      ],
      [],
    )

    expect(uses.map((use) => use.name)).toEqual(['base'])
  })

  // A reference at the very end of the document has no next character at all.
  // An implementation that indexed past the end and tested the result would
  // read `undefined` as "not a terminator" only by accident.
  it('finds a reference that ends the document', () => {
    expect(artifactUses('motd', [profile('base', 'source = konfig://motd')], [])).toHaveLength(1)
  })

  // Word characters, dots and dashes continue a name; everything else ends it.
  // These are the terminators an operator actually writes, and each one is a
  // use that must be found.
  it.each(['"', ' ', '\n', ')', '}'])('treats %j as the end of a reference', (terminator) => {
    const uses = artifactUses(
      'motd',
      [profile('base', `source = konfig://motd${terminator}rest`)],
      [],
    )

    expect(uses).toHaveLength(1)
  })

  // ...and these continue it, so the shorter artifact is not being referenced.
  it.each(['x', '9', '_', '.', '-'])('treats %j as part of a longer name', (continuation) => {
    const uses = artifactUses(
      'motd',
      [profile('base', `source = konfig://motd${continuation}`)],
      [],
    )

    expect(uses).toEqual([])
  })

  // The same artifact named twice in one profile is one use of it, not two: the
  // count is "how many documents depend on this", and a profile that writes the
  // same file to two paths has not doubled that dependency.
  it('counts a document once however often it names the artifact', () => {
    const uses = artifactUses(
      'motd',
      [
        profile(
          'base',
          'file "a" { source = "konfig://motd" }\nfile "b" { source = "konfig://motd" }',
        ),
      ],
      [],
    )

    expect(uses).toHaveLength(1)
  })

  // A profile with no document at all is a real payload: the list endpoint has
  // returned an empty string for a profile mid-sync. It must be skipped rather
  // than throw, because a thrown render on the files page takes the whole table
  // with it - including the rows for the artifacts that were fine.
  it('survives a document the controlplane left empty or absent', () => {
    const malformed = [
      profile('empty', ''),
      { id: 'p-null', name: 'null', document: undefined as unknown as string },
    ]

    expect(() => artifactUses('motd', malformed, [])).not.toThrow()
    expect(artifactUses('motd', malformed, [])).toEqual([])
  })

  // The mirror of the prefix cases above, asserted from the other end: the
  // longer artifact has to be findable in a document that also names the
  // shorter one. A fix that made `motd` stop matching `motd.bak` by cutting the
  // scan at the first dot would pass every test above and lose this one, and
  // the artifact it lost would be the backup file somebody is about to delete.
  it('finds the longer artifact in a document that names both', () => {
    const document =
      'file "a" { source = "konfig://motd" }\nfile "b" { source = "konfig://motd.bak" }'

    expect(artifactUses('motd.bak', [profile('base', document)], [])).toHaveLength(1)
    expect(artifactUses('motd', [profile('base', document)], [])).toHaveLength(1)
  })

  // Artifact names are data, not our words: the file store is addressed by the
  // exact name an operator uploaded, and `konfig://MOTD` is a reference to a
  // different artifact than `konfig://motd` - the controlplane will not resolve
  // one to the other. A matcher that lowercased either side to be helpful would
  // report a use that does not exist, which is the false positive that stops an
  // operator deleting a file nothing needs.
  it('does not treat a differently-cased reference as a use', () => {
    const uses = artifactUses(
      'motd',
      [profile('base', 'file "motd" { source = "konfig://MOTD" }')],
      [],
    )

    expect(uses).toEqual([])
  })

  // Every document that names it, in the order it was handed them. The count is
  // read out as "2 uses" beside a delete button, so a document dropped here is
  // a converge that fails after the operator acts on this page.
  it('names every document that references it, in the order given', () => {
    const uses = artifactUses(
      'motd',
      [
        profile('base', 'source = "konfig://motd"'),
        profile('web', 'file "nginx" { source = "konfig://nginx.conf" }'),
        profile('edge', 'source = "konfig://motd"'),
      ],
      [module('greeting', 'source = "konfig://motd"'), module('unrelated', 'source = "/etc/motd"')],
    )

    expect(uses.map((use) => `${use.kind} ${use.name}`)).toEqual([
      'profile base',
      'profile edge',
      'module greeting',
    ])
  })

  // The empty-document guard again, on the module half. The two halves run the
  // same matcher but they are two separate filters, and the files page renders
  // both lists into one tooltip - so a module mid-sync throwing takes the whole
  // table down exactly as a profile would, including the rows for the artifacts
  // that were fine.
  it('survives a module document the controlplane left empty or absent', () => {
    const malformed = [
      module('empty', ''),
      { id: 'm-null', name: 'null', document: undefined as unknown as string },
    ]

    expect(() => artifactUses('motd', [], malformed)).not.toThrow()
    expect(artifactUses('motd', [], malformed)).toEqual([])
  })

  it('reports nothing when there is no config at all', () => {
    expect(artifactUses('motd', [], [])).toEqual([])
  })
})
