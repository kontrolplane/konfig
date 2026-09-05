import type { Selector } from '@/lib/api/types'
import { requirementPredicate } from '@/lib/selector'
import { DetailCard, DetailEmpty, DetailRow } from '@/components/Detail'

// A selector as a card of fact/predicate rows: how profiles, values, and
// schedule targets all say which agents they apply to. An empty selector is
// spelled out rather than left blank, because "matches everything" is the
// riskiest case to misread.
export function SelectorCard({ selector, subject }: { selector: Selector; subject: string }) {
  // A selector with no requirements arrives as an absent list rather than an
  // empty one, so treat both the same way: server-side, neither narrows anything.
  const reqs = selector.requirements ?? []

  if (reqs.length === 0) {
    return (
      <DetailEmpty>
        no requirements: {subject} applies to every agent in the organisation.
      </DetailEmpty>
    )
  }

  return (
    <DetailCard>
      {reqs.map((r, i) => (
        <DetailRow
          key={`${r.fact}-${i}`}
          label={<code className="min-w-0 break-all text-xs">{r.fact}</code>}
        >
          {/* break-all because a predicate is often one unbroken token (a
              `matches` glob or an `in` list joined by pipes) and this card
              usually sits in the narrow supporting column of a detail page. */}
          <code className="min-w-0 break-all text-xs font-normal">{requirementPredicate(r)}</code>
        </DetailRow>
      ))}
    </DetailCard>
  )
}
