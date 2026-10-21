export type CodeLanguage = 'hcl' | 'bash' | 'json' | 'conf' | 'text'

// A tiny, dependency-free syntax highlighter for the documentation code samples.
// It emits Prism-compatible `.token.*` spans, so the shared token CSS in
// index.css themes it (light/dark); but with no package to resolve, it behaves
// identically in dev, prod, and any container. Good enough for HCL/shell/JSON
// snippets; not a general-purpose parser.
// note: naive linear scan; fine for short doc samples.
type Rule = [type: string, re: RegExp]

// Emitted without a span: identifiers, whitespace, or a single other char.
const PLAIN: Rule = ['plain', /^(?:[A-Za-z_][\w-]*|\s+|[\s\S])/]
const STRING: Rule = ['string', /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/]
const NUMBER: Rule = ['number', /^-?\b\d+(?:\.\d+)?\b/]

const HCL_RULES: Rule[] = [
  ['comment', /^#[^\n]*/],
  // `//` only opens a comment at the head of a line: mid-line it is far more
  // often a url (the state view renders real config files, which are full of
  // them) than a comment.
  ['line-comment', /^\/\/[^\n]*/],
  STRING,
  // an attribute/key name: an identifier directly before `=` or `:`
  ['property', /^[A-Za-z_][\w-]*(?=\s*[:=])/],
  ['boolean', /^\b(?:true|false|null)\b/],
  NUMBER,
  ['punctuation', /^[{}[\]()=,:]/],
  PLAIN,
]

// The chrome bar names a language, so the tokens have to be that language's.
// Every sample used to run through the HCL rules: a shell `--flag` and a `$VAR`
// got no token at all, and `:` and `=` inside a command were read as property
// assignments, so the label promised a grammar the colours did not reflect.
const BASH_RULES: Rule[] = [
  ['comment', /^#[^\n]*/],
  STRING,
  // `${VAR}`, `$VAR`, `$1`
  ['variable', /^\$(?:\{[^}]*\}|[A-Za-z_]\w*|\d+)/],
  // a long or short option
  ['attr-name', /^(?:--[A-Za-z][\w-]*|-[A-Za-z]+)\b/],
  // the command at the head of a line or after a pipe/&&
  ['function', /^[A-Za-z_][\w./-]*(?=\s|$)/],
  NUMBER,
  ['punctuation', /^[|&;<>(){}[\]=]/],
  PLAIN,
]

const JSON_RULES: Rule[] = [
  // a quoted key: a string directly before `:`
  ['property', /^"(?:\\.|[^"\\])*"(?=\s*:)/],
  STRING,
  ['boolean', /^\b(?:true|false|null)\b/],
  NUMBER,
  ['punctuation', /^[{}[\],:]/],
  PLAIN,
]

const RULES_BY_LANGUAGE: Record<CodeLanguage, Rule[]> = {
  hcl: HCL_RULES,
  conf: HCL_RULES,
  bash: BASH_RULES,
  json: JSON_RULES,
  // Diagrams: box-drawing art that any grammar would paint at random.
  text: [PLAIN],
}

// Whether nothing but whitespace has been emitted since the last newline, so
// the `//` rule can tell an indented comment from a url, and so the bash
// `function` rule only fires on a command position rather than every bare word.
export function highlightCode(code: string, language: CodeLanguage = 'hcl'): string {
  // A language with no rule table becomes escaped plain text rather than being
  // run through HCL's rules. The union is closed, so this is only reachable by a
  // cast or by a value that came off the wire - but colouring a document with a
  // grammar that is not its own is exactly the bug the BASH_RULES note above
  // describes: the chrome bar names a language and the colours contradict it.
  // Uncoloured and correct beats coloured and wrong. It still escapes, because
  // the return value reaches dangerouslySetInnerHTML on every path.
  const RULES = RULES_BY_LANGUAGE[language]
  if (!RULES) return escapeHtml(code)

  let out = ''
  let rest = code
  let lineStart = true

  while (rest.length > 0) {
    let consumed = 0

    for (const [type, re] of RULES) {
      if (type === 'line-comment' && !lineStart) continue
      if (type === 'function' && !lineStart) continue
      const match = re.exec(rest)
      if (!match || match[0].length === 0) continue

      const raw = match[0]
      const text = escapeHtml(raw)
      const token = type === 'line-comment' ? 'comment' : type
      out += type === 'plain' ? text : `<span class="token ${token}">${text}</span>`
      consumed = raw.length
      lineStart = /\S/.test(raw) ? /\n\s*$/.test(raw) : lineStart || raw.includes('\n')
      break
    }

    // Nothing consumed means the scan cannot advance, and the loop would spin
    // forever on a document an operator is trying to read - a hung tab, not a
    // wrong colour. PLAIN's trailing `[\s\S]` means no rule table here can
    // reach this today; the guard is for the rule added later, because the
    // failure mode is severe and silent until it happens on real config.
    if (consumed === 0) {
      out += escapeHtml(rest.slice(0, 1))
      consumed = 1
    }

    rest = rest.slice(consumed)
  }
  return out
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string)
}
