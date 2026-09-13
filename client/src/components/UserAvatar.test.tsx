import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { UserAvatar } from './UserAvatar'

// The same nineteen lines were written four times - twice in nav-user.tsx alone,
// again on the account page, again in MemberAvatar - each with its own take on
// the border, so one avatar was subtly four. What is pinned here is the part
// that differed between the copies: the initials rule and the swatch border.
//
// Radix's AvatarImage only replaces the fallback once the image has loaded, and
// nothing loads on the server, so static markup is always the fallback. That is
// the branch worth testing anyway: the picture is the browser's problem, the
// initials are this component's.

const html = (props: Parameters<typeof UserAvatar>[0]) =>
  renderToStaticMarkup(<UserAvatar {...props} />)

// The initials sit in the avatar-fallback slot; the swatch treatment is applied
// there rather than on the shell, so that is what the border assertions read.
const fallbackClass = (markup: string) =>
  /data-slot="avatar-fallback"[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? ''

describe('UserAvatar', () => {
  it('takes initials from the name when there is one', () => {
    expect(html({ name: 'Levi van Noort' })).toContain('LV')
    expect(html({ name: 'Ada Lovelace', email: 'ada@example.test' })).toContain('AL')
  })

  // A one-word name is common (a service account, a display name someone set to
  // a handle) and must not produce an empty circle.
  it('handles a single-word name', () => {
    expect(html({ name: 'ada' })).toContain('A')
  })

  // Two characters is the whole design: three initials in a size-8 circle is
  // unreadable, and the fallback has no room to grow.
  it('never renders more than two characters', () => {
    const markup = html({ name: 'Jean Baptiste Pierre Antoine' })
    const text = /<span[^>]*>([^<]*)<\/span>\s*<\/span>$/.exec(markup.trim())

    expect(text?.[1]).toBe('JB')
  })

  // An invited member who has not signed up yet has an email and no name, which
  // is exactly when the team page renders one of these.
  it('falls back to the email when no name is known', () => {
    expect(html({ email: 'ada@example.test' })).toContain('AD')
  })

  // The circle still has to be a circle with something in it. A blank one in a
  // member list reads as a rendering failure.
  it('renders a placeholder rather than nothing when it knows neither', () => {
    expect(html({})).toContain('?')
  })

  describe('the colour swatch', () => {
    // The border only appears when a colour is set: white against a light
    // surface is otherwise an invisible circle, and without the swatch's edge an
    // operator cannot tell they picked anything on /account.
    it('adds a border only for a chosen colour', () => {
      // Scoped to the fallback: the Avatar shell carries an `after:border-border`
      // hairline of its own, so a whole-markup search would pass either way.
      expect(fallbackClass(html({ name: 'Ada', color: '#ffffff' }))).toContain('border-border')
      expect(fallbackClass(html({ name: 'Ada' }))).not.toContain('border-border')
    })

    // The point of letting someone pick a background is that the initials stay
    // legible on it, which a fixed foreground colour cannot promise.
    //
    // The two inks rather than #000/#fff: the console's palette is a duotone,
    // and the pure black and white this used to return were the only two
    // off-palette colours the interface painted. The swatches on /account are
    // navy and cream for the same reason, so those are the two asserted here -
    // a light swatch still takes the dark ink and a dark one the light.
    it('picks a readable foreground for the colour that was chosen', () => {
      expect(html({ name: 'Ada', color: '#F4E8C1' })).toContain('color:#14325C')
      expect(html({ name: 'Ada', color: '#14325C' })).toContain('color:#F4E8C1')
    })

    it('leaves the background alone when no colour was chosen', () => {
      expect(html({ name: 'Ada' })).not.toContain('background-color')
    })
  })

  it('threads caller classes onto the avatar and its fallback separately', () => {
    const markup = html({ name: 'Ada', className: 'size-10', fallbackClassName: 'text-base' })

    expect(markup).toContain('size-10')
    expect(markup).toContain('text-base')
  })
})
