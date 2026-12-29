import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { PayloadView } from './PayloadView'

// PayloadView renders a payload the console did not author: a task's dispatch
// arguments or an event's data, typed `any` at the wire and arbitrary at
// runtime. Almost everything worth testing here is therefore hostile input
// rather than layout, and the tests are ordered by what the failure costs: the
// first four are the ones that white-screen the page or freeze the tab, because
// the raw json is built during render and a throw there unmounts the tree the
// operator was reading their evidence out of.

function draw(payload?: Record<string, unknown>) {
  return renderToStaticMarkup(<PayloadView payload={payload} />)
}

// Tag-stripped, for asserting on what a reader actually sees.
//
// The highlighter's spans come out without a separator, unlike every other tag:
// they sit between the characters of one token, so the usual tag-to-space strip
// turned `{}` into `{ }` and `"abc"` into ` " abc " `. Entities are decoded for
// the same reason - a value's own quotes are what is being asserted on. The XSS
// tests deliberately assert against the raw html instead.
function text(html: string) {
  return html
    .replace(/<\/?span[^>]*>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('PayloadView', () => {
  describe('payloads that used to take the page with them', () => {
    it('renders a cyclic payload instead of throwing', () => {
      // JSON.stringify throws "Converting circular structure to JSON". That
      // throw happened inside a useMemo during render, so it was not a broken
      // pane - it was an unmounted tree, a white page where the dispatch was.
      const cyclic: Record<string, unknown> = { name: 'web-01' }
      cyclic['self'] = cyclic
      cyclic['nested'] = { back: cyclic }

      const html = draw(cyclic)

      expect(html).not.toBe('')
      expect(text(html)).toContain('web-01')
      // The cycle is named rather than silently dropped: a key that vanishes
      // reads as a payload that never carried it.
      expect(html).toContain('[circular]')
    })

    it('does not hang or throw on a payload nested past the stack', () => {
      // 20 levels is nothing; JSON.stringify recurses, so the depth that
      // matters is the one that exhausts the stack. The tolerant pass recurses
      // too, which is why there is a third answer after it.
      let deep: Record<string, unknown> = { leaf: true }
      for (let i = 0; i < 120_000; i += 1) deep = { down: deep }

      const html = draw({ state: 'x', args: deep })

      expect(html).not.toBe('')
      expect(text(html)).toContain('could not be serialised as json')
    })

    it('renders a twenty-level payload in full rather than degrading', () => {
      let deep: Record<string, unknown> = { leaf: 'bottom' }
      for (let i = 0; i < 20; i += 1) deep = { down: deep }

      const html = draw({ args: deep })

      // Deep is not the same as too deep: an ordinary nested payload must come
      // out exactly, not with the fallback the previous test asserts. It is
      // long enough to start collapsed, so the disclosure's line count is what
      // says the whole thing serialised.
      expect(text(html)).not.toContain('could not be serialised')
      expect(Number(/(\d+) lines/.exec(text(html))?.[1])).toBeGreaterThan(40)
    })

    it('caps a huge payload instead of pasting it into the document', () => {
      // An event's data carries a whole command's stdout. `konfig query` over a
      // big host puts megabytes in one field, and the pane used to render all
      // of it and then tokenise it character by character.
      const html = draw({ stdout: 'x'.repeat(2_000_000) })

      expect(html.length).toBeLessThan(400_000)
      expect(text(html)).toContain('more characters not shown')
      // And the tokeniser never saw it: lib/highlight.ts slices the remainder
      // of the string per token, so it is quadratic in length.
      expect(html).not.toContain('class="token')
    })

    it('does not tokenise a large nested value either', () => {
      const html = draw({ report: { blob: 'y'.repeat(60_000) } })

      expect(html).not.toContain('class="token')
      expect(html).not.toBe('')
    })

    it('survives a bigint and a function, which JSON.stringify will not', () => {
      const html = draw({ size: BigInt('9007199254740993'), fn: () => 1 })

      expect(html).not.toBe('')
      expect(text(html)).toContain('9007199254740993')
    })
  })

  describe('markup built from payload content', () => {
    // Verified by reading lib/highlight.ts: it escapes & < > in every token's
    // text, and the only value interpolated into an attribute is its own token
    // class, taken from a fixed list of rule names. A payload string can
    // therefore contribute text nodes to the highlighted html but never a tag
    // and never an attribute. These tests pin that from the outside, because
    // the html reaches the DOM through dangerouslySetInnerHTML.
    const attack = '<img src=x onerror="alert(1)">'

    it('escapes a script payload in a plain value', () => {
      const html = draw({ note: attack })

      expect(html).not.toContain('<img')
      expect(html).toContain('&lt;img')
    })

    it('escapes it on the highlighted path too', () => {
      // `command` is one of the fields highlighted as bash, so this value goes
      // through the tokeniser and out through dangerouslySetInnerHTML. Padded
      // past the inline length so it renders as a block rather than beside its
      // label.
      const html = draw({
        command: `echo ${attack} # padding so this value is long enough to become a block`,
      })

      expect(html).toContain('class="token')
      expect(html).not.toContain('<img')
      expect(html).not.toContain('onerror="alert')
    })

    it('escapes it inside a nested object rendered as json', () => {
      const html = draw({ args: { html: attack } })

      expect(html).not.toContain('<img')
      expect(html).toContain('&lt;img')
    })

    it('escapes a key that is itself markup', () => {
      const html = draw({ '</code><script>alert(1)</script>': 'v' })

      expect(html).not.toContain('<script')
      expect(html).toContain('&lt;script')
    })

    it('never builds a link out of a payload value', () => {
      // The other way a payload becomes executable is a href: a `javascript:`
      // url in an anchor the pane built. There are no anchors here at all, and
      // this is what keeps it that way.
      const html = draw({
        url: 'javascript:alert(1)',
        source: 'data:text/html,<script>alert(1)</script>',
      })

      expect(html).not.toContain('href')
      expect(html).not.toContain('<a ')
    })
  })

  describe('every json type', () => {
    it('tells null apart from a key that was not sent', () => {
      const html = text(draw({ result: null, error: undefined }))

      // JSON.stringify drops an undefined key entirely, so "null" for both
      // would make this list and the raw pane disagree about whether the key
      // exists.
      expect(html).toContain('null')
      expect(html).toContain('not set')
    })

    it('renders an empty string as a visible pair of quotes', () => {
      // An empty value beside its label is indistinguishable from a rendering
      // bug; the quotes say the payload carried the key and it was empty.
      expect(text(draw({ revision: '' }))).toContain('""')
    })

    it('renders booleans, numbers and zero', () => {
      const html = text(draw({ fast: false, retries: 0, ratio: -1.5 }))

      expect(html).toContain('false')
      expect(html).toContain('0')
      expect(html).toContain('-1.5')
    })

    it('renders an empty object and an empty array as what they are', () => {
      const html = text(draw({ meta: {}, hosts: [] }))

      expect(html).toContain('{}')
      expect(html).toContain('[]')
    })

    it('keeps a key with unusual characters exactly as sent', () => {
      const html = text(draw({ 'x-konfig/Trace-ID': 'abc', 'ünïcode.key': 1 }))

      expect(html).toContain('x-konfig/Trace-ID')
      expect(html).toContain('ünïcode.key')
    })

    it('reads a payload that is not an object at all', () => {
      // Typed as an object map, but `any` at the wire. Object.keys over a
      // string rendered one field per character index; over a number it
      // rendered "no payload", which is a lie about a payload that arrived.
      const array = renderToStaticMarkup(
        <PayloadView payload={[1, 2, 3] as unknown as Record<string, unknown>} />,
      )
      const string = renderToStaticMarkup(
        <PayloadView payload={'converge failed' as unknown as Record<string, unknown>} />,
      )

      expect(text(array)).toContain('array payload')
      expect(text(array)).toContain('[')
      expect(text(string)).toContain('string payload')
      expect(text(string)).toContain('converge failed')
      expect(text(string)).not.toContain('no payload')
    })

    it('says "no payload" only when there is none', () => {
      const none = draw(undefined)
      const some = draw({ fast: true })

      expect(text(none)).toContain('no payload')
      expect(text(none)).toContain('empty')
      expect(text(some)).not.toContain('no payload')
      // Distinct, so a component that threw and rendered '' cannot satisfy the
      // assertion above.
      expect(none).not.toBe(some)
    })
  })

  describe('a desired state', () => {
    it('summarises what was dispatched and lays the resources out', () => {
      const html = text(
        draw({
          state: { files: [{ name: 'sshd', path: '/etc/ssh/sshd_config', content: 'X11=no' }] },
          test: true,
          fast: false,
        }),
      )

      expect(html).toContain('1 resource')
      expect(html).toContain('dry run')
      expect(html).toContain('/etc/ssh/sshd_config')
    })

    it('says a state declares nothing rather than rendering an empty pane', () => {
      const html = text(draw({ state: { files: [], packages: [] }, test: false }))

      expect(html).toContain('this state declares no resources')
    })

    // Agents upgrade independently of this console, so an agent one release
    // ahead dispatches resource kinds that were not in the generated types when
    // this bundle was built. buildStateSections reads named fields, so such a
    // kind produced no section, added nothing to the count, and vanished - the
    // pane reporting a smaller dispatch than the one that went out.
    it('shows a resource kind newer than this console rather than dropping it', () => {
      const html = draw({
        state: {
          files: [{ name: 'motd', path: '/etc/motd', content: 'hello' }],
          zfs_datasets: [{ name: 'tank/data', quota: '10G' }],
        },
      })

      expect(text(html)).toContain('unrecognised resource kinds')
      expect(text(html)).toContain('zfs_datasets')
      expect(text(html)).toContain('tank/data')
      // And the header count says so, because the resource count beside it is
      // what this console could read, not the size of the dispatch.
      expect(text(html)).toContain('1 unrecognised kind')
    })

    it('does not claim a state of unknown kinds declares no resources', () => {
      const html = text(draw({ state: { zfs_datasets: [{ name: 'tank' }] } }))

      expect(html).toContain('zfs_datasets')
      expect(html).not.toContain('declares no resources')
    })

    it('leaves the state s own metadata out of the unrecognised list', () => {
      // sources/outcomes/converged_at ride along with a state read from the api
      // and are not part of what was dispatched.
      const html = text(
        draw({
          state: {
            files: [{ name: 'motd', path: '/etc/motd' }],
            sources: { 'file.motd': { origin: 'profile' } },
            converged_at: '2026-09-07T12:00:00Z',
            converged_sha: 'abc123',
          },
        }),
      )

      expect(html).not.toContain('unrecognised')
    })
  })

  describe('accessibility and typography', () => {
    const long = { motd: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') }

    it('collapses a long body behind a real button with aria-expanded', () => {
      const html = draw(long)

      // Not a div with onClick: the disclosure has to be reachable and
      // announced. aria-controls is what names the pane it opens, so a reader
      // that jumps to the button knows where its content is.
      expect(html).toContain('<button')
      expect(html).toContain('aria-expanded="false"')
      expect(html).toContain('aria-controls="')
      // Collapsed, so the forty lines are not in the document yet.
      expect(text(html)).not.toContain('line 39')
    })

    it('keeps a payload key out of the chrome lowercasing', () => {
      // index.css lowercases <button>. The disclosure's visible label is the
      // payload's own key, so without data-verbatim a key named AWS_REGION read
      // as "show aws_region" - a key the controlplane was never sent.
      const html = draw({
        AWS_REGION: Array.from({ length: 40 }, (_, i) => `us-east-${i}`).join('\n'),
      })

      expect(html).toContain('data-verbatim')
      expect(/data-verbatim[^>]*>AWS_REGION</.test(html)).toBe(true)
    })

    it('labels the copy and raw toggles, and ties raw to the pane it swaps', () => {
      const html = draw({ fast: true })

      expect(html).toContain('aria-label="copy payload as json"')
      expect(html).toContain('aria-pressed="false"')
      expect(html).toContain('aria-controls="')
      // Icon-only decoration next to text that already says it.
      expect(html).toContain('aria-hidden="true"')
    })

    it('uses the shared focus utility rather than a hand-written ring', () => {
      const html = draw(long)

      expect(html).toContain('focus-ring')
      expect(html).not.toContain('focus-visible:ring-2')
    })

    it('breaks a long unbroken value instead of widening the pane', () => {
      // A 120-character templated path and a sha have no break opportunity, so
      // they blow the container out and make the page scroll sideways.
      //
      // break-words rather than the break-all this used to assert: a payload key
      // and a short value must not wrap at all, and break-all sets min-content to
      // one character, which is what let a resource name and a selector be sliced
      // mid-segment (`environment=productio`/`n,datacentre=`). break-words keeps
      // min-content at the longest hyphen-run, so the row claims real width
      // before it yields any, and still breaks an opportunity-free token.
      const html = draw({ digest: 'sha256:' + 'a'.repeat(64) })

      expect(html).toContain('break-words')
      expect(html).not.toContain('break-all')
    })

    it('scrolls a wide body inside its own container', () => {
      const html = draw({ motd: 'a'.repeat(4_000) })

      // overflow-x-auto on the <pre>, not on the pane: one long rendered
      // template line must not make the whole dialog scroll sideways.
      expect(html).toContain('overflow-x-auto')
    })
  })

  describe('work it does not do', () => {
    // The raw json is only built when something on screen reads it. A state
    // payload carries every managed file, so serialising it on mount was a full
    // pass over megabytes for a button most operators never press; copy now
    // serialises on click instead.
    it('does not serialise a laid-out payload until raw or copy asks for it', () => {
      const spy = vi.spyOn(JSON, 'stringify')
      try {
        draw({ command: 'echo hi', fast: true, motd: 'x'.repeat(200) })
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })

    // The count is read without splitting the body into an array of lines, and
    // has to agree with what that split said, trailing newline included.
    it('counts the lines of a body exactly as split would', () => {
      const body = Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n') + '\n'
      expect(text(draw({ motd: body }))).toContain(`${body.split('\n').length} lines`)
    })
  })
})

// The copy button's name is fixed by aria-label, so its visible "copied" never
// reaches a screen reader; the status node does, and it has to be mounted
// while empty for the live region to fire.
describe('copy feedback', () => {
  it('has a live region for the copy outcome, present before anything is copied', () => {
    const markup = draw({ command: 'uptime' })

    expect(markup).toContain('role="status"')
    expect(markup).not.toContain('copied to the clipboard')
  })
})
