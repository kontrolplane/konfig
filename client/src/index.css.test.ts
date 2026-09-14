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

  // The palette is split on purpose: the brand owns light, this file owns dark.
  //
  // It works by source order, not by weight - `app.css`'s `.dark` and the local
  // one are both (0,1,0) and this file is imported second - so the thing worth
  // pinning is that the import is still there and still first. Restating a name
  // in the local dark block is the deliberate act; restating one for light
  // would be the drift the brand repository exists to end.
  it('takes the light theme from the brand rather than restating it', () => {
    expect(css).toContain("@import './brand/app.css'")
    const light = css.slice(0, css.indexOf('.dark {'))
    for (const token of ['--background:', '--primary:', '--destructive:', '--sidebar:']) {
      expect(light).not.toContain(token)
    }
  })

  // The dark theme is the neutral one the console had before the brand landed,
  // and it is the theme the console defaults to. If this block ever stops
  // restating --background, dark silently becomes the brand's navy plate.
  it("keeps its own dark theme, overriding the brand's", () => {
    const dark = css.slice(css.indexOf('.dark {'))
    expect(dark).toMatch(/--background:\s*oklch\(0\.145 0 0\)/)
    expect(dark).toContain('color-scheme: dark')
  })

  // The brand introduced these four names and components now rely on them
  // (`bg-destructive text-destructive-foreground`, the filled CRITICAL swatch).
  // The dark outcome colours are light, so their ink is the dark ground - and
  // without these the dark theme inherits the brand's cream and paints cream on
  // amber.
  it('carries its own outcome foregrounds in the dark theme', () => {
    const dark = css.slice(css.indexOf('.dark {'))
    for (const token of [
      '--destructive-foreground:',
      '--success-foreground:',
      '--warning-foreground:',
      '--info-foreground:',
    ]) {
      expect(dark).toContain(token)
    }
  })

  // The suffixed families are fontsource's naming; the brand's @font-face
  // registers the unsuffixed ones. Redeclaring these here would match no
  // @font-face at all and render the whole console in the system font.
  it('does not redeclare the font families the brand registers', () => {
    expect(css).not.toContain('Space Grotesk Variable')
    expect(css).not.toContain('JetBrains Mono Variable')
  })
})
