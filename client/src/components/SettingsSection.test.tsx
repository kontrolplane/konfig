import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { SettingsSection } from './SettingsSection'

// Five pages consume this shell, so the fork it replaced was five pages' worth
// of drift. Two props carry the reasons it changed at all: `tone`, because the
// agent settings tab was hand-building a danger zone this component could not
// express, and `titleAs`, because a section nested under an h2 was emitting a
// second h2 and breaking the page outline.

const section = (props: Partial<Parameters<typeof SettingsSection>[0]> = {}) =>
  renderToStaticMarkup(
    <SettingsSection title="general" {...props}>
      <p>body</p>
    </SettingsSection>,
  )

describe('SettingsSection', () => {
  it('renders the title, the body, and a description when given one', () => {
    const markup = section({ description: 'how this agent is addressed' })

    expect(markup).toContain('general')
    expect(markup).toContain('<p>body</p>')
    expect(markup).toContain('how this agent is addressed')
  })

  it('omits the description block entirely rather than rendering an empty one', () => {
    expect(section()).not.toContain('data-slot="card-description"')
  })

  it('renders a footer only when there is one', () => {
    expect(section({ footer: <button>update</button> })).toContain('update')
    expect(section()).not.toContain('data-slot="card-footer"')
  })

  describe('heading level', () => {
    // The heading is what a screen-reader user navigates the settings page by,
    // and the common case is a page built from a PageHeader h1 and these
    // sections. Defaulting to h3 took those pages h1 -> h3 with nothing at level
    // 2, which is a gap a reader navigating by heading falls straight through.
    it('is h2 by default, so a page of sections has no gap at level 2', () => {
      expect(section()).toContain('<h2')
      expect(section()).not.toContain('<h3')
    })

    // The nested case: a section inside another page's chrome, under its h1 and
    // tab nav. The alternative - nesting a heading inside a styled div and
    // inheriting its type - is what this prop exists to stop.
    it('can be dropped to h3 for a section inside another page', () => {
      const markup = section({ titleAs: 'h3' })

      expect(markup).toContain('<h3')
      expect(markup).not.toContain('<h2')
    })
  })

  describe('the danger zone', () => {
    // The destructive treatment is the whole contract of `tone`: a section that
    // deletes an agent has to look unlike the one that renames it, and before
    // this prop the agent settings tab hand-built that look.
    it('marks the surface and the title when the tone is destructive', () => {
      const markup = section({ tone: 'destructive' })

      expect(markup).toContain('ring-destructive/30')
      expect(markup).toContain('text-destructive')
    })

    it('leaves an ordinary section untouched', () => {
      const markup = section()

      expect(markup).not.toContain('ring-destructive')
      expect(markup).not.toContain('text-destructive')
    })
  })
})
