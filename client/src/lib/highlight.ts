export type CodeLanguage = 'hcl' | 'bash' | 'json' | 'conf' | 'text'

// A tiny, dependency-free syntax highlighter for the documentation code samples.
// It emits Prism-compatible `.token.*` spans, so the shared token CSS in
// index.css themes it (light/dark); but with no package to resolve, it behaves
// identically in dev, prod, and any container. Good enough for HCL/shell/JSON
// snippets; not a general-purpose parser.
//
// Each rule table is compiled into one sticky (`y`) alternation and matched at
// a cursor into the whole document (see `compile` below), so a token costs one
// regex exec rather than one per rule tried. Measured on a 2.7MB json document
// in V8 that is ~150ms where the rule-by-rule scan over `rest.slice(n)` took
// ~210-250ms, with byte-identical output.
//
// Sticky matching sees the characters before the cursor, which the sliced scan
// never did, so a leading `\b` would now look back at the previous token. None
// of the rules carry one: in the sliced scan a leading `\b` before a word char
// always held (start of input), so dropping it is the same grammar. Trailing
// `\b` and lookaheads look forward and behave exactly as before. Every rule's
// inner groups are non-capturing, which `compile` relies on to tell from the
// capture index which rule matched.
// The rule regexes below are only ever read for their `.source`.
type Rule = [type: string, re: RegExp]

// Emitted without a span: identifiers, whitespace, or a single other char.
const PLAIN: Rule = ['plain', /(?:[A-Za-z_][\w-]*|\s+|[\s\S])/]
const STRING: Rule = ['string', /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/]
const NUMBER: Rule = ['number', /-?\d+(?:\.\d+)?\b/]

const HCL_RULES: Rule[] = [
  ['comment', /#[^\n]*/],
  // `//` only opens a comment at the head of a line: mid-line it is far more
  // often a url (the state view renders real config files, which are full of
  // them) than a comment.
  ['line-comment', /\/\/[^\n]*/],
  STRING,
  // an attribute/key name: an identifier directly before `=` or `:`
  ['property', /[A-Za-z_][\w-]*(?=\s*[:=])/],
  ['boolean', /(?:true|false|null)\b/],
  NUMBER,
  ['punctuation', /[{}[\]()=,:]/],
  PLAIN,
]

// The chrome bar names a language, so the tokens have to be that language's.
// Every sample used to run through the HCL rules: a shell `--flag` and a `$VAR`
// got no token at all, and `:` and `=` inside a command were read as property
// assignments, so the label promised a grammar the colours did not reflect.
const BASH_RULES: Rule[] = [
  ['comment', /#[^\n]*/],
  STRING,
  // `${VAR}`, `$VAR`, `$1`
  ['variable', /\$(?:\{[^}]*\}|[A-Za-z_]\w*|\d+)/],
  // a long or short option
  ['attr-name', /(?:--[A-Za-z][\w-]*|-[A-Za-z]+)\b/],
  // the command at the head of a line or after a pipe/&&
  ['function', /[A-Za-z_][\w./-]*(?=\s|$)/],
  NUMBER,
  ['punctuation', /[|&;<>(){}[\]=]/],
  PLAIN,
]

const JSON_RULES: Rule[] = [
  // a quoted key: a string directly before `:`
  ['property', /"(?:\\.|[^"\\])*"(?=\s*:)/],
  STRING,
  ['boolean', /(?:true|false|null)\b/],
  NUMBER,
  ['punctuation', /[{}[\],:]/],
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

// Hoisted rather than written inline in the loop: they run once per token.
const NON_SPACE = /\S/
const NEWLINE_THEN_SPACE = /\n\s*$/

// Recently highlighted documents, keyed by language and source.
//
// The same document is highlighted again far more often than a new one is: the
// documentation page re-mounts every sample on each visit, a payload body
// drops its html when collapsed and re-tokenises on expand, and a dialog
// re-tokenises everything it holds each time it is reopened. The output is a
// pure function of the input, so a small LRU (a Map re-inserted on hit keeps
// insertion order as recency) answers those from memory. Bounded by total
// characters as well as entries, so a handful of large documents cannot pin
// megabytes - and a single document over the budget is never stored at all.
const CACHE_ENTRIES = 200
const CACHE_CHARS = 1_000_000
const cache = new Map<string, string>()
let cachedChars = 0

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

  const key = `${language}\u0000${code}`
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }

  const out = scan(code, RULES)
  remember(key, out)
  return out
}

type Compiled = { types: string[]; re: RegExp }

// One alternation per rule table, two flavours: with and without the rules that
// only fire at the head of a line. Regex alternation tries its branches left to
// right at the same position and takes the first that matches, which is exactly
// the rule-table semantics, so a token costs one exec instead of up to eight.
const compiled = new Map<Rule[], [atLineStart: Compiled, midLine: Compiled]>()
function compile(rules: Rule[]): [Compiled, Compiled] {
  const build = (subset: Rule[]): Compiled => ({
    types: subset.map(([type]) => type),
    re: new RegExp(subset.map(([, re]) => `(${re.source})`).join('|'), 'y'),
  })
  const pair: [Compiled, Compiled] = [
    build(rules),
    build(rules.filter(([type]) => type !== 'line-comment' && type !== 'function')),
  ]
  compiled.set(rules, pair)
  return pair
}

function scan(code: string, RULES: Rule[]): string {
  const [head, mid] = compiled.get(RULES) ?? compile(RULES)
  let out = ''
  let pos = 0
  // Whether nothing but whitespace has been emitted since the last newline, so
  // the `//` rule can tell an indented comment from a url, and so the bash
  // `function` rule only fires on a command position rather than every bare word.
  let lineStart = true

  while (pos < code.length) {
    let consumed = 0
    const { types, re } = lineStart ? head : mid
    re.lastIndex = pos
    const match: RegExpExecArray | null = re.exec(code)
    if (match && match[0].length > 0) {
      let i = 1
      while (match[i] === undefined) i++
      const type = types[i - 1] as string
      const raw: string = match[0]
      const text = escapeHtml(raw)
      const token = type === 'line-comment' ? 'comment' : type
      out += type === 'plain' ? text : `<span class="token ${token}">${text}</span>`
      consumed = raw.length
      lineStart = NON_SPACE.test(raw)
        ? NEWLINE_THEN_SPACE.test(raw)
        : lineStart || raw.includes('\n')
    }

    // Nothing consumed means the scan cannot advance, and the loop would spin
    // forever on a document an operator is trying to read - a hung tab, not a
    // wrong colour. PLAIN's trailing `[\s\S]` means no rule table here can
    // reach this today; the guard is for the rule added later, because the
    // failure mode is severe and silent until it happens on real config.
    if (consumed === 0) {
      out += escapeHtml(code.charAt(pos))
      consumed = 1
    }

    pos += consumed
  }
  return out
}

function remember(key: string, html: string) {
  const size = key.length + html.length
  if (size > CACHE_CHARS) return
  cache.set(key, html)
  cachedChars += size
  while (cache.size > CACHE_ENTRIES || cachedChars > CACHE_CHARS) {
    const oldest = cache.keys().next().value as string
    cachedChars -= oldest.length + (cache.get(oldest) as string).length
    cache.delete(oldest)
  }
}

// Hoisted so the replacer does not allocate a lookup object per escaped char.
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

function escapeHtml(value: string): string {
  return value.replace(/[&<>]/g, (c) => ESCAPES[c] as string)
}
