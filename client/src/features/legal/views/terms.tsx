// The standalone public terms page, as a named component rather than an inline
// arrow function in the route tree, so `lazyRouteComponent` has an export to
// pull.
//
// Terms and Privacy used to share one views/public.tsx, which imported both
// documents from one content module: /legal/terms downloaded the privacy policy
// with it. A module per document keeps each public route's chunk to the one
// document it renders.

import { PublicLegalPage } from './LegalDocument'
import { termsDoc } from './content/terms'

export function Terms() {
  return <PublicLegalPage doc={termsDoc} />
}
