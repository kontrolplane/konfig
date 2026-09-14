import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { SelectorCard } from './SelectorCard'
import type { Requirement, Selector } from '@/lib/api/types'

// A selector decides which machines an operation lands on. Every misreading of
// this card is therefore an operator being wrong about a fleet, and the two
// directions are not equally bad: reading "matches nothing" as "matches
// everything" is how somebody converges four hundred hosts by accident, which
// is why the empty case is spelled out in words rather than left blank, and why
// a requirement that narrows nothing says so.

const card = (requirements: Requirement[] | undefined, subject = 'this profile') =>
  renderToStaticMarkup(
    <SelectorCard selector={{ requirements } as unknown as Selector} subject={subject} />,
  )

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

describe('SelectorCard', () => {
  describe('a selector with no requirements', () => {
    // A blank panel here reads as "no targeting information", and the truth is
    // the opposite: server-side an empty selector matches every agent in the
    // organisation. This is the sentence the whole component exists for.
    it('says it applies to every agent, in words', () => {
      expect(text(card([]))).toContain('applies to every agent in the organisation')
    })

    // The generated type says `requirements: Requirement[]`, but a nil slice in
    // Go marshals to `null`, and a selector with no requirements - the "matches
    // every agent" case, the most common one there is - is exactly what arrives
    // that way. Reading `.length` off it threw, so the cheapest selector to
    // write was the one that broke the page.
    it('treats an absent list the same as an empty one', () => {
      expect(text(card(undefined))).toContain('applies to every agent in the organisation')
      expect(text(card(undefined))).toBe(text(card([])))
    })

    it('names the subject it was given, so the sentence is about something', () => {
      expect(text(card([], 'this schedule'))).toContain('this schedule applies to every agent')
    })
  })

  describe('a selector that narrows', () => {
    it('renders the fact and its predicate as a row each', () => {
      const markup = card([
        { fact: 'os', operator: 'equals', value: 'debian' },
        { fact: 'role', operator: 'in', values: ['web', 'edge'] },
      ])

      expect(text(markup)).toContain('os')
      expect(text(markup)).toContain('equals debian')
      expect(text(markup)).toContain('in web|edge')
    })

    // A fact name and its value are data: `os` is not `OS` to the controlplane,
    // and this card is what an operator checks a selector against before
    // running something across a fleet.
    it('exempts the fact and the value from the console’s lowercasing chrome', () => {
      const markup = card([{ fact: 'Cloud.Region', operator: 'equals', value: 'EU-West-1' }])

      expect(markup).toContain('Cloud.Region')
      expect(markup).toContain('EU-West-1')
      expect((markup.match(/data-verbatim/g) ?? []).length).toBe(2)
    })

    // A `matches` glob or a piped `in` list is one unbroken token, and this card
    // usually sits in the narrow supporting column of a detail page.
    //
    // `break-words`, not the `break-all` this used to assert and not the
    // `wrap-anywhere` that replaced it. break-all breaks between any two
    // characters, including where a real opportunity sits one character away:
    // two renders caught `enviro`/`nment` and `datac`/`entre` at a 560px column.
    // `wrap-anywhere` breaks identically to break-words at a fixed width - the
    // difference between the two is only min-content, and `anywhere` counts its
    // arbitrary breaks toward it, so this column collapsed to one character of
    // intrinsic width and the row's flex handed it a sliver:
    // `kubernetes.io/cluste`/`r-service-account-`/`name`. Under break-words
    // min-content stays the longest hyphen-run, the column claims the width the
    // hyphen break needs, and the same fact reads
    // `kubernetes.io/cluster-`/`service-account-name`.
    it('lets an unbroken predicate break, at its own opportunities first', () => {
      const markup = card([{ fact: 'hostname', operator: 'matches', value: 'web-*.eu-west-1.*' }])

      expect(markup).toContain('break-words')
      expect(markup).toContain('min-w-0')
      expect(markup).not.toContain('break-all')
      expect(markup).not.toContain('wrap-anywhere')
    })

    // Nothing to flag: a complete requirement must not be annotated, or the
    // annotation on an incomplete one stops carrying any weight.
    it('says nothing extra about a requirement it can read', () => {
      const markup = card([
        { fact: 'os', operator: 'equals', value: 'debian' },
        { fact: 'kernel', operator: 'exists' },
        { fact: 'role', operator: 'in', values: ['web'] },
        { fact: 'env', operator: 'not_equals', value: 'prod' },
        { fact: 'hostname', operator: 'matches', value: 'web-*' },
      ])

      expect(text(markup)).not.toContain('matches no agent')
      expect(text(markup)).not.toContain('narrows nothing')
      expect(markup).not.toContain('text-destructive')
    })
  })

  // A half-written requirement renders, by default, as an ordinary narrowing
  // rule - "not_equals" with nothing after it looks like a filter. What the
  // controlplane does with it is a different thing, and each line below mirrors
  // `requirementHolds` in lib/selector.ts rather than guessing.
  describe('a requirement it cannot read as written', () => {
    it('names a missing fact instead of rendering a blank label', () => {
      const markup = card([{ fact: '', operator: 'equals', value: 'debian' }])

      expect(text(markup)).toContain('no fact')
      expect(text(markup)).toContain('matches no agent')
    })

    it('says an empty `in` list matches no agent', () => {
      expect(text(card([{ fact: 'role', operator: 'in', values: [] }]))).toContain(
        'no values, so this matches no agent',
      )
      expect(text(card([{ fact: 'role', operator: 'in' }]))).toContain('matches no agent')
    })

    it('says an `equals` with no value matches no agent', () => {
      expect(text(card([{ fact: 'os', operator: 'equals' }]))).toContain('matches no agent')
    })

    // Precisely, not approximately: globMatches('') compiles to /^$/, so this is
    // the agents whose fact is the empty string, which is a different claim from
    // "nothing" and would be a small lie told in the name of a tidier sentence.
    it('says what an empty `matches` pattern really selects', () => {
      expect(text(card([{ fact: 'hostname', operator: 'matches' }]))).toContain(
        'matches only an empty fact value',
      )
    })

    // The dangerous direction, and the reason the annotation exists at all.
    // `value !== r.value` against an undefined value is true for every agent,
    // fact present or not - so the row reads as a filter and filters nothing. An
    // operator who reads it as a filter concludes an operation is targeted when
    // it is aimed at the whole fleet.
    it('says a `not_equals` with no value narrows nothing', () => {
      const markup = card([{ fact: 'env', operator: 'not_equals' }])

      expect(text(markup)).toContain('excludes nothing and narrows nothing')
      expect(text(markup)).not.toContain('matches no agent')
    })

    // An operator the console has not been taught about is a console that is
    // behind the controlplane. Predicting a match either way would be inventing
    // a cause; saying it cannot predict is the honest answer.
    it('refuses to predict an operator it does not know', () => {
      const markup = card([
        { fact: 'os', operator: 'startswith' as unknown as 'equals', value: 'deb' },
      ])

      expect(text(markup)).toContain('does not know this operator')
      expect(text(markup)).not.toContain('matches no agent')
    })

    // The readings must be distinguishable rather than one shared warning: which
    // way a broken requirement fails is the whole decision an operator makes
    // next.
    it('distinguishes matching nothing from narrowing nothing', () => {
      const nothing = text(card([{ fact: 'os', operator: 'equals' }]))
      const everything = text(card([{ fact: 'os', operator: 'not_equals' }]))

      expect(nothing).not.toBe(everything)
      expect(nothing).not.toContain('narrows nothing')
      expect(everything).not.toContain('matches no agent')
    })

    // An incomplete requirement does not make the rest of the selector
    // unreadable, and hiding the complete rows would take away the part the
    // operator can still act on.
    it('still renders the requirements around it', () => {
      const markup = text(
        card([
          { fact: 'os', operator: 'equals', value: 'debian' },
          { fact: 'env', operator: 'not_equals' },
        ]),
      )

      expect(markup).toContain('equals debian')
      expect(markup).toContain('narrows nothing')
    })
  })
})
