export type CodeLanguage = 'hcl' | 'bash' | 'json'

// A tiny, dependency-free syntax highlighter for the documentation code samples.
// It emits Prism-compatible `.token.*` spans, so the shared token CSS in
// index.css themes it (light/dark) — but with no package to resolve, it behaves
// identically in dev, prod, and any container. Good enough for HCL/shell/JSON
// snippets; not a general-purpose parser.
// ponytail: naive linear scan; fine for short doc samples.
const RULES: [type: string, re: RegExp][] = [
  ['comment', /^(?:#[^\n]*|\/\/[^\n]*)/],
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
  while (rest.length > 0) {
    for (const [type, re] of RULES) {
      const match = re.exec(rest)
      if (!match) continue
      const text = escapeHtml(match[0])
      out += type === 'plain' ? text : `<span class="token ${type}">${text}</span>`
      rest = rest.slice(match[0].length)
      break
    }
  }
  return out
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string)
}
