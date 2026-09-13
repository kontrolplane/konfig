import type { ReactNode } from 'react'

// One section of the reference: an anchor, the name the table of contents and
// the heading both render, and the body. Content as data, so the contents and
// the document cannot disagree about what is on the page.
export type Section = { id: string; title: string; body: ReactNode }
