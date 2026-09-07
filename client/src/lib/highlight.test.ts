import { describe, expect, it } from 'vitest'

import { highlightCode } from './highlight'

// The highlighter's output goes straight into `dangerouslySetInnerHTML` (see
// CodeBlock), and it is fed real config files off the wire - a profile's HCL, a
// reactor's args, whatever a repo happens to contain. So two things are being
// pinned here: that the language named on the chrome bar is the grammar the
// colours actually reflect, and that no input can escape the token spans and
// become markup.

// tokens pulls the `class="token x"` names out in order, so a test can say what
// a snippet was read as without depending on the surrounding whitespace or on
// which characters happened to be emitted plain.
function tokens(html: string): string[] {
  return [...html.matchAll(/class="token ([a-z-]+)"/g)].map((m) => m[1])
}

// tokenFor returns the token class a given piece of source was wrapped in, or
// undefined if it was emitted plain. This is the assertion that matters for a
// language rule: not how many spans there are, but whether *this* fragment got
// the right one.
function tokenFor(html: string, text: string): string | undefined {
  return new RegExp(`class="token ([a-z-]+)">${escapeRe(text)}<`).exec(html)?.[1]
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

describe('highlightCode', () => {
  // This is a security property, not a cosmetic one. The console renders config
  // documents it did not author, and the highlighted string is injected as raw
  // HTML - so anything the escaping misses is stored XSS in whatever page shows
  // that document.
  describe('escaping', () => {
    it('cannot be made to emit markup', () => {
      const html = highlightCode('<script>alert(1)</script>', 'bash')

      expect(html).not.toContain('<script')
      expect(html).not.toContain('</script>')
      // The brackets survive as entities (possibly in separate punctuation
      // spans), so the sample still *reads* as `<script>` without being one.
      expect(html.replace(/<\/?span[^>]*>/g, '')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
    })

    it('escapes angle brackets and ampersands in every language', () => {
      for (const language of ['hcl', 'conf', 'bash', 'json'] as const) {
        const html = highlightCode('a = "<img src=x onerror=y> & more"', language)

        expect(html).not.toMatch(/<(?!\/?span)/)
        expect(html).toContain('&amp;')
      }
    })

    // A quoted string is the most likely place for hostile input to arrive (a
    // url, a command, a message), and it is also the branch that wraps the raw
    // match in a span - so it gets its own check that the escaping happens
    // before the wrapping rather than after.
    it('escapes inside a string token rather than around it', () => {
      const html = highlightCode('url = "</span><b>x</b>"', 'hcl')

      expect(html).not.toContain('<b>')
      expect(html).toContain('&lt;/span&gt;')
    })
  })

  // Every sample used to run through the HCL rules regardless of the label on
  // the chrome bar. These are the cases that were visibly wrong.
  describe('bash', () => {
    it('tokenises flags and variables, which the hcl rules gave nothing at all', () => {
      const html = highlightCode('konfig apply --profile web $KONFIG_ENV', 'bash')

      expect(tokenFor(html, '--profile')).toBe('attr-name')
      expect(tokenFor(html, '$KONFIG_ENV')).toBe('variable')
    })

    it('reads short options and every shape of variable expansion', () => {
      expect(tokenFor(highlightCode('tar -xzf a.tgz', 'bash'), '-xzf')).toBe('attr-name')
      expect(tokenFor(highlightCode('echo ${HOME}', 'bash'), '${HOME}')).toBe('variable')
      expect(tokenFor(highlightCode('echo $1', 'bash'), '$1')).toBe('variable')
    })

    it('marks the command at the head of the line, not every bare word', () => {
      const html = highlightCode('konfig apply web', 'bash')

      // Exactly one `function` token: the command position. `apply` and `web`
      // are arguments and must not be dressed as commands.
      expect(tokens(html).filter((t) => t === 'function')).toHaveLength(1)
      expect(tokenFor(html, 'konfig')).toBe('function')
    })

    // `:` and `=` inside a command were being read as property assignments by
    // the HCL rules, so a docker run line came out looking like a config block.
    it('does not invent properties out of an assignment inside a command', () => {
      const html = highlightCode('docker run -e KONFIG_ADDR=http://cp:8080 konfig', 'bash')

      expect(tokens(html)).not.toContain('property')
    })
  })

  describe('json', () => {
    it('separates a quoted key from a quoted value', () => {
      const html = highlightCode('{"name": "web-01"}', 'json')

      expect(tokenFor(html, '"name"')).toBe('property')
      expect(tokenFor(html, '"web-01"')).toBe('string')
    })

    it('tokenises literals and numbers', () => {
      const html = highlightCode('{"enabled": true, "port": 8080, "extra": null}', 'json')

      expect(tokenFor(html, 'true')).toBe('boolean')
      expect(tokenFor(html, '8080')).toBe('number')
      expect(tokenFor(html, 'null')).toBe('boolean')
    })

    // `#` is a comment in HCL and not in JSON; a JSON document containing one in
    // a string must not have the rest of the line swallowed.
    it('does not treat a hash as a comment', () => {
      const html = highlightCode('{"colour": "#ff0000"}', 'json')

      expect(tokens(html)).not.toContain('comment')
      expect(tokenFor(html, '"#ff0000"')).toBe('string')
    })
  })

  // hcl is the default and the language most of the console's documents are, so
  // the language-aware rules must not have changed what it already did.
  describe('hcl', () => {
    it('reads attributes, strings, numbers, literals and comments', () => {
      const html = highlightCode('# a profile\nname = "web"\nport = 8080\nenabled = true', 'hcl')

      expect(tokenFor(html, '# a profile')).toBe('comment')
      expect(tokenFor(html, 'name')).toBe('property')
      expect(tokenFor(html, '"web"')).toBe('string')
      expect(tokenFor(html, '8080')).toBe('number')
      expect(tokenFor(html, 'enabled')).toBe('property')
      expect(tokenFor(html, 'true')).toBe('boolean')
    })

    // The state view renders real config files, which are full of urls. `//`
    // opens a comment only at the head of a line, or the rest of a line would
    // grey out from the middle of an https:// the moment one appeared.
    it('treats // as a comment only at the head of a line', () => {
      expect(tokenFor(highlightCode('  // a note', 'hcl'), '// a note')).toBe('comment')

      const url = highlightCode('mirror = http://example.test/a', 'hcl')
      expect(tokens(url)).not.toContain('comment')
    })

    it('is what `conf` uses, so an ini-ish file is not left unhighlighted', () => {
      expect(highlightCode('listen = 8080', 'conf')).toBe(highlightCode('listen = 8080', 'hcl'))
    })

    it('is the default for a caller that names no language', () => {
      expect(highlightCode('name = "web"')).toBe(highlightCode('name = "web"', 'hcl'))
    })
  })

  // The scan consumes the input one match at a time; a rule that matched an
  // empty string would spin forever, and a dropped character would silently
  // corrupt a document an operator is reading. Round-tripping the text out of
  // the markup is what says neither happened.
  it('preserves the source exactly, for every language', () => {
    const source = '# note\nkey = "value" # trailing\nlist = [1, 2]\nrun --flag $VAR\n'

    for (const language of ['hcl', 'conf', 'bash', 'json'] as const) {
      const text = highlightCode(source, language)
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')

      expect(text).toBe(source)
    }
  })

  it('renders an empty document as an empty string rather than hanging', () => {
    expect(highlightCode('', 'hcl')).toBe('')
  })
})
