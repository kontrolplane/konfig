// The console paints one theme.
//
// It used to carry two - this dark one and a light one - behind a preference in
// localStorage, a pre-paint script in index.html, a `prefers-color-scheme`
// listener to follow the OS while the preference was "system", and a `dark:`
// variant on every component that needed to differ. All of that existed to keep
// a surface correct that almost nobody looked at: the console ships dark and is
// read dark.
//
// What is left is the one fact the Toaster needs. Sonner tints itself and has
// no notion of inheriting, so it has to be told; everything else reads the
// palette from CSS variables and needs to know nothing.
//
// If a second theme ever comes back, it comes back here - and `index.css` goes
// back to two blocks and a variant at the same time. Keeping this function
// rather than inlining the string at the one call site is what makes that one
// edit instead of a search.
export type Theme = 'dark'

export function theme(): Theme {
  return 'dark'
}
