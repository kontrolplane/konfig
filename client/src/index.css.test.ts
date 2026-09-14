import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Read from disk rather than imported: vitest stubs css modules to an empty
// string by default, and the stub applies to `?raw` too, so an import here
// would assert against "" and pass no matter what this file said.
const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')

// The stylesheet's own regression test.
//
// Tailwind does not error on a utility that was never defined - it emits
// nothing, and `className="focus-ring"` becomes a no-op that renders as the
// browser's default outline. So when a refactor of this file dropped
// `prose-link`, `focus-ring`, `focus-ring-inset`, the smooth-scroll guard, the
// reduced-motion spinner rule and `pre { tab-size: 2 }`, every call site went on
// compiling, the build stayed green and all 529 tests passed. Nothing in the
// toolchain had an opinion, because nothing here is reachable from a component
// test.
//
// These are the rules other files *name by string*, which is exactly the kind of
// coupling a type checker cannot see. Asserting they exist is cheap; finding out
// from a screenshot that the console lost its focus rings is not.
describe('index.css', () => {
  // Said by name across the app: List rows, inventory rows, site-header, the
  // agent layout, DetailNotFound, Prose's links.
  it.each(['prose-link', 'focus-ring', 'focus-ring-inset', 'label-text'])(
    'defines the %s utility',
    (utility) => {
      expect(css).toContain(`@utility ${utility} {`)
    },
  )

  // Base rules with no call site at all, so nothing else can miss them.
  it('keeps the base rules that no component references', () => {
    expect(css).toMatch(/scroll-behavior:\s*smooth/)
    expect(css).toMatch(/prefers-reduced-motion/)
    // Slowed rather than stopped: a spinner is often the only sign a converge is
    // still running, so removing it would take information away.
    expect(css).toMatch(/\.animate-spin\s*\{\s*animation-duration:\s*4s/)
    expect(css).toMatch(/tab-size:\s*2/)
  })

  // One palette, on :root. The console used to carry two plus a preference, a
  // pre-paint script and a media-query listener; if a `.dark {` block ever
  // reappears here, the second theme has come back with it and theme.ts,
  // index.html and the settings page all have to come back too.
  it('paints one theme, from one block', () => {
    expect(css).toContain(':root {')
    expect(css).not.toMatch(/^\.dark\s*\{/m)
    expect(css).toMatch(/color-scheme: dark/)
  })

  // The variant survives the collapse on purpose: components/ui carries
  // upstream's dark-ground refinements (a destructive badge is
  // `bg-destructive/10` with `dark:bg-destructive/20`), and index.html marks
  // <html class="dark"> as a constant so they still apply.
  it('keeps the dark variant so the primitives keep their refinements', () => {
    expect(css).toContain('@custom-variant dark')
  })

  // Components rely on these four (`bg-destructive text-destructive-foreground`
  // in ui/button, the filled CRITICAL swatch on the advisories table). The
  // outcome colours are lightened for a dark ground, so their ink is the ground.
  it('defines the outcome foregrounds the filled variants need', () => {
    for (const token of [
      '--destructive-foreground:',
      '--success-foreground:',
      '--warning-foreground:',
      '--info-foreground:',
    ]) {
      expect(css).toContain(token)
    }
  })

  // The one typo nothing else would catch.
  //
  // fonts.css registers the faces; index.css names them. If the two disagree -
  // and they did, because fontsource called them "Space Grotesk Variable" - no
  // @font-face matches, and the whole console renders in the system font with
  // no error anywhere. So this asserts the names against the file that actually
  // registers them rather than against a hardcoded string.
  it('names exactly the font families the brand registers', () => {
    const fonts = readFileSync(new URL('./brand/fonts.css', import.meta.url), 'utf8')
    const registered = new Set([...fonts.matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1]))
    expect(registered.size).toBeGreaterThan(0)

    const named = [...css.matchAll(/--font-(?:sans|mono):\s*'([^']+)'/g)].map((m) => m[1])
    expect(named).toHaveLength(2)
    for (const family of named) {
      expect(registered).toContain(family)
    }
  })
})
