// The standalone public privacy page; see terms.tsx for why each document has
// its own module.

import { PublicLegalPage } from './LegalDocument'
import { privacyDoc } from './content/privacy'

export function Privacy() {
  return <PublicLegalPage doc={privacyDoc} />
}
