import type { Selector } from '@/lib/api/types'
import { requirementPredicate } from '@/lib/selector'
import { DetailCard, DetailEmpty, DetailRow } from '@/components/Detail'

// A selector as a card of fact/predicate rows — how profiles, values, and
// schedule targets all say which agents they apply to. An empty selector is
// spelled out rather than left blank, because "matches everything" is the
// riskiest case to misread.
export function SelectorCard({ selector, subject }: { selector: Selector; subject: string }) {
  const reqs = selector.requirements

  if (reqs.length === 0) {
    return (
      <DetailEmpty>
        no requirements &mdash; {subject} applies to every agent in the organisation.
      </DetailEmpty>
    )
  }

  return (
    <DetailCard>
      {reqs.map((r, i) => (
        <DetailRow key={`${r.fact}-${i}`} label={<code className="text-xs">{r.fact}</code>}>
          <code className="text-xs font-normal">{requirementPredicate(r)}</code>
        </DetailRow>
      ))}
    </DetailCard>
  )
}
