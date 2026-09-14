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

  // The Separator primitive rather than a hand-typed bordered div: it is
  // decorative by default, so a screen reader does not announce a separator
  // between every settings section on a five-section page, and index.css styles
  // it by data-slot.
  it('divides the header from the body with the separator primitive', () => {
    expect(section()).toContain('data-slot="separator"')
  })

  describe('heading level', () => {
    // The heading is what a screen-reader user navigates the settings page by.
    // Defaulting to h3 puts a section under the page's h1/h2 correctly.
    it('is h3 by default', () => {
      expect(section()).toContain('<h3')
    })

    // A page whose sections are its top-level structure needs h2, and the
    // alternative - nesting an h2 inside a styled div and inheriting its type -
    // is what this prop exists to stop.
    it('can be raised to h2 for a page whose sections are its structure', () => {
      const markup = section({ titleAs: 'h2' })

      expect(markup).toContain('<h2')
      expect(markup).not.toContain('<h3')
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
