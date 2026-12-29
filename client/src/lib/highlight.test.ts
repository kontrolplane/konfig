// index.css is read off disk rather than imported. `?raw` is the idiomatic vite
// way and does not work here: vitest stubs CSS imports, so `index.css?raw`
// resolves to an empty string and the assertion below would pass against
// nothing at all. The suppression is because @types/node is not a dependency of
// this client - the import is real, only its types are missing.
// @ts-expect-error - no @types/node; readFileSync is untyped here
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { highlightCode, type CodeLanguage } from './highlight'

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
      for (const language of ['hcl', 'conf', 'bash', 'json', 'text'] as const) {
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

    // What makes escaping `&`, `<` and `>` *sufficient* here rather than merely
    // conventional: no input ever lands in an attribute position. The only
    // attribute the highlighter writes is `class`, and its value comes from the
    // hard-coded rule table - so a quote in the source cannot close an attribute,
    // because there is no attribute open around it. This is the assertion that
    // holds that property: every class attribute in the output, for input chosen
    // to break out of one, is a name from the table.
    it('never lets input reach an attribute, which is why quotes need no escaping', () => {
      const hostile = '" class="evil" onclick="x" y="'
      const tag =
        /^(?:<\/span>|<span class="token (?:comment|punctuation|string|number|boolean|property|attr-name|function|variable)">)$/

      for (const language of ['hcl', 'conf', 'bash', 'json'] as const) {
        // Every tag in the output, not every `name=` in the text: the hostile
        // input reads back as `onclick="x"` inside a span, which is inert text
        // precisely because its brackets were escaped.
        for (const emitted of highlightCode(hostile, language).match(/<[^>]*>/g) ?? []) {
          expect(emitted).toMatch(tag)
        }
      }
    })

    // A single pass over `[&<>]`, so an entity already in the source is escaped
    // once and reads back as itself. Escaping `<` and then `&` would turn a
    // literal `&lt;` in a config file into `&amp;lt;` on one pass and back into a
    // live `<` on a naive unescape - the classic double-encoding hole.
    it('escapes an ampersand once, not twice', () => {
      expect(highlightCode('a = "&lt;b&gt;"', 'hcl')).toContain('&amp;lt;b&amp;gt;')
      expect(highlightCode('a & b', 'bash')).toContain('&amp;')
      expect(highlightCode('a & b', 'bash')).not.toContain('&amp;amp;')
    })

    // The last character of a document is its own branch: a `<` there is the
    // final token emitted, and an off-by-one in the scan would drop it or emit
    // it raw as the loop exits.
    it('escapes a bracket at the very end of the document', () => {
      expect(highlightCode('role <', 'bash')).toContain('&lt;')
      expect(highlightCode('role <', 'bash')).not.toMatch(/<(?!\/?span)/)
      expect(highlightCode('<', 'json')).toBe('&lt;')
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

    for (const language of ['hcl', 'conf', 'bash', 'json', 'text'] as const) {
      const text = highlightCode(source, language)
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')

      expect(text).toBe(source)
    }
  })

  it('leaves a text diagram without tokens, however much it looks like code', () => {
    expect(tokens(highlightCode('agent.<id> = "apply" # 10s', 'text'))).toEqual([])
  })

  it('renders an empty document as an empty string rather than hanging', () => {
    expect(highlightCode('', 'hcl')).toBe('')
  })

  // A language the rule table has no entry for can only arrive through a cast or
  // off the wire, and the honest answer is no colours rather than HCL's: the
  // chrome bar names the language, and dressing a shell script in HCL's property
  // colours is the bug the language-aware rules were added to fix. It still has
  // to escape, because the caller puts the result in dangerouslySetInnerHTML
  // whatever came back.
  it('degrades an unknown language to escaped plain text rather than guessing', () => {
    const unknown = 'yaml' as CodeLanguage

    expect(highlightCode('name: web', unknown)).toBe('name: web')
    expect(highlightCode('<img src=x onerror=alert(1)>', unknown)).toBe(
      '&lt;img src=x onerror=alert(1)&gt;',
    )
    expect(highlightCode('a = "x"', unknown)).not.toContain('<span')
  })

  // The scan matches at a cursor into the whole document (one sticky
  // alternation per rule table) where it used to run `^`-anchored rules over
  // `rest.slice(n)`. A sticky match can see the character before the cursor,
  // which the sliced scan never could, so these pin the places that difference
  // would show: a keyword or number directly after a token that ended on a word
  // character. The output here is what the sliced scan produced.
  it('reads a token after a word-ending token exactly as the sliced scan did', () => {
    expect(highlightCode('1true', 'hcl')).toBe('1<span class="token boolean">true</span>')
    expect(highlightCode('a=1true', 'json')).toBe('a=1<span class="token boolean">true</span>')
    expect(tokenFor(highlightCode('"k":-5', 'json'), '-5')).toBe('number')
    expect(tokenFor(highlightCode('x1 2', 'hcl'), '2')).toBe('number')
    // The line-head-only rules still only fire at a line head.
    expect(tokenFor(highlightCode('a // b\n  // c', 'hcl'), '// c')).toBe('comment')
    expect(highlightCode('a // b', 'hcl')).not.toContain('token comment')
  })

  // Results are cached (a re-mounted docs sample, a payload body re-expanded),
  // so a repeat call has to be indistinguishable from a first one - including
  // the same source under a different language, which is a different answer.
  it('answers a repeat call identically and keys the cache by language', () => {
    const source = 'name = "web" # note\n{"a": true}'
    const first = highlightCode(source, 'hcl')
    expect(highlightCode(source, 'hcl')).toBe(first)
    expect(highlightCode(source, 'json')).not.toBe(first)
    expect(highlightCode(source, 'json')).toBe(highlightCode(source, 'json'))

    // Larger than the cache's whole budget, so it is never stored; it still
    // has to come back highlighted, and the same on the second call.
    const big = '{"k": 1}\n'.repeat(150_000)
    const once = highlightCode(big, 'json')
    expect(once.startsWith('<span class="token punctuation">{</span>')).toBe(true)
    expect(highlightCode(big, 'json')).toBe(once)
  })

  // The scan consumes the input one match at a time, so a rule that matched
  // nothing would spin forever - a hung tab on a config document an operator is
  // reading, with no error anywhere. The guard makes that structurally
  // impossible; these are the inputs most likely to find a gap in the rule
  // tables, and the assertion is simply that the call returns at all.
  it('always terminates, on input no rule was written for', () => {
    const awkward = [
      '\u0000\u0001\u007f',
      '\\',
      '"unterminated',
      "'",
      '###',
      '--',
      '$',
      '${',
      '\r\n\r\n',
      '\u00e9\u4e16\ud83d\ude80',
      '\ud83d', // a lone surrogate, which is one code unit and not a character
      '-',
      '[',
      '='.repeat(500),
    ]

    for (const language of ['hcl', 'conf', 'bash', 'json'] as const) {
      for (const input of awkward) {
        expect(() => highlightCode(input, language)).not.toThrow()
        expect(highlightCode(input, language).length).toBeGreaterThanOrEqual(input.length)
      }
    }
  })

  // The token names are a contract with index.css, which is where they get their
  // colour: `.token.variable` and the rest resolve to `--sh-*`, defined on
  // `:root` and re-defined on `.dark`. A name emitted here with no rule there is
  // an unhighlighted fragment - and because the two files are edited by different
  // hands for different reasons, the drift is silent and shows up as one token
  // type quietly going plain.
  it('emits only token names index.css gives a colour', () => {
    const css: string = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
    const styled = new Set([...css.matchAll(/\.token\.([a-z-]+)/g)].map((m) => m[1]))

    const samples: Record<CodeLanguage, string> = {
      hcl: '# note\n// note\nname = "web"\nport = 8080\nenabled = true\nlist = [1, 2]',
      conf: '# note\nlisten = 8080\nname = "web"\ntls = true',
      bash: '# note\nkonfig apply --profile web $VAR "quoted" 8080 | tail -n 1',
      json: '{"name": "web", "port": 8080, "enabled": true, "extra": null}',
      text: 'agent ──► controlplane',
    }

    const emitted = new Set<string>()
    for (const language of Object.keys(samples) as CodeLanguage[]) {
      for (const name of tokens(highlightCode(samples[language], language))) emitted.add(name)
    }

    // If the samples above stop exercising the rule tables this test proves
    // nothing, so the breadth is asserted too.
    expect(emitted.size).toBeGreaterThanOrEqual(9)
    for (const name of emitted) expect(styled).toContain(name)
  })
})
