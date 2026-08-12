export type CodeLanguage = 'hcl' | 'bash' | 'json' | 'conf'

// A tiny, dependency-free syntax highlighter for the documentation code samples.
// It emits Prism-compatible `.token.*` spans, so the shared token CSS in
// index.css themes it (light/dark); but with no package to resolve, it behaves
// identically in dev, prod, and any container. Good enough for HCL/shell/JSON
// snippets; not a general-purpose parser.
// ponytail: naive linear scan; fine for short doc samples.
const RULES: [type: string, re: RegExp][] = [
  ['comment', /^#[^\n]*/],
  // `//` only opens a comment at the head of a line: mid-line it is far more
  // often a url (the state view renders real config files, which are full of
  // them) than a comment.
  ['line-comment', /^\/\/[^\n]*/],
  ['string', /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/],
  // an attribute/key name: an identifier directly before `=` or `:`
  ['property', /^[A-Za-z_][\w-]*(?=\s*[:=])/],
  ['boolean', /^\b(?:true|false|null)\b/],
  ['number', /^-?\b\d+(?:\.\d+)?\b/],
  ['punctuation', /^[{}[\]()=,:]/],
  // identifiers, whitespace, or a single other char: emitted without a span
  ['plain', /^(?:[A-Za-z_][\w-]*|\s+|[\s\S])/],
]

export function highlightCode(code: string): string {
  let out = ''
  let rest = code
  // Whether nothing but whitespace has been emitted since the last newline, so
  // the `//` rule can tell an indented comment from a url.
  let lineStart = true

  while (rest.length > 0) {
    for (const [type, re] of RULES) {
      if (type === 'line-comment' && !lineStart) continue
      const match = re.exec(rest)
      if (!match) continue

      const raw = match[0]
      const text = escapeHtml(raw)
      const token = type === 'line-comment' ? 'comment' : type
      out += type === 'plain' ? text : `<span class="token ${token}">${text}</span>`
      rest = rest.slice(raw.length)
      lineStart = /\S/.test(raw) ? /\n\s*$/.test(raw) : lineStart || raw.includes('\n')
      break
    }
  }
  return out
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string)
}
