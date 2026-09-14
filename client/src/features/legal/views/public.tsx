// The standalone public documents, as components rather than as inline arrow
// functions in the route tree, so `lazyRouteComponent` has a named export to
// pull and the 641-line document bodies load with the page instead of with the
// app.

import { PublicLegalPage } from './LegalDocument'
import { privacyDoc, termsDoc } from './content'

export function Terms() {
  return <PublicLegalPage doc={termsDoc} />
}

export function Privacy() {
  return <PublicLegalPage doc={privacyDoc} />
}
