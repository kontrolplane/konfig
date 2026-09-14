import type { Requirement, Selector, SelectorOperator } from '@/lib/api/types'
import { requirementPredicate } from '@/lib/selector'
import { DetailCard, DetailEmpty, DetailRow } from '@/components/Detail'

// A selector as a card of fact/predicate rows: how profiles, values, and
// schedule targets all say which agents they apply to. An empty selector is
// spelled out rather than left blank, because "matches everything" is the
// riskiest case to misread.
//
// A selector with no requirements arrives as an absent list rather than an
// empty one, so treat both the same way: server-side, neither narrows anything.
export function SelectorCard({ selector, subject }: { selector: Selector; subject: string }) {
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
      {reqs.map((r, i) => {
        const unreadable = degenerate(r)

        return (
          <DetailRow
            key={`${r.fact}-${i}`}
            label={
              r.fact ? (
                <code data-verbatim className="min-w-0 break-words text-ui">
                  {r.fact}
                </code>
              ) : (
                // A row with a blank label reads as a rendering fault, and an
                // operator's next move is to reload rather than to go and fix
                // the requirement. Name the gap instead.
                <span className="text-destructive">no fact</span>
              )
            }
          >
            {/* `break-words`, not the `break-all` this carried and not the
                `wrap-anywhere` that replaced it. The premise was right - a
                predicate is often one unbroken token, and this card sits in the
                narrow supporting column of a detail page - but break-all breaks
                between *any* two characters, including where a real break
                opportunity sits one character away. Two independent renders
                caught it: at a 560px column the targets card read
                `enviro`/`nment`, `datac`/`entre`, `equals pr`/`oduction`, and
                `kubernetes.io/cl`/`uster-service-ac`/`count-name`.
                `wrap-anywhere` was tried next and is not the answer either.
                Rendered at a fixed width, `anywhere` and `break-words` break
                identically - the difference between them is only min-content,
                and `anywhere` counts its arbitrary breaks toward it, so this
                column collapses to one character of intrinsic width and is
                handed a sliver by the row's flex. In this card that was visible:
                `kubernetes.io/cluste`/`r-service-account-`/`name` under
                `anywhere`, against `kubernetes.io/cluster-`/`service-account-name`
                under break-words, where min-content stays the longest hyphen-run
                and the column claims the width the hyphen break needs.
                data-verbatim because a fact name and its value are data: `os`
                is not `OS` to the controlplane, and this card is what an
                operator checks a selector against. */}
            <code data-verbatim className="min-w-0 break-words text-ui font-normal">
              {requirementPredicate(r)}
            </code>
            {unreadable && (
              // The row above renders whatever the requirement says, which for a
              // half-written one looks like an ordinary narrowing rule. Saying
              // what the controlplane will really do with it is the whole point:
              // reading "not_equals" as a filter when it excludes nothing is how
              // an operator concludes an operation is targeted when it is not.
              <span className="mt-0.5 block text-2xs text-destructive">{unreadable}</span>
            )}
          </DetailRow>
        )
      })}
    </DetailCard>
  )
}

const KNOWN_OPERATORS: SelectorOperator[] = ['equals', 'not_equals', 'matches', 'in', 'exists']

// What the controlplane actually does with a requirement that is missing the
// half it compares against. Each line mirrors `requirementHolds` in
// lib/selector.ts, which mirrors pkg/targeting.Matches - so these say what will
// happen rather than what looks likely.
//
// Most of these land on "matches no agent", which is the safe direction: an
// operation that reaches nothing is visible immediately. `not_equals` is the one
// that fails the other way, and it is the reason this function exists at all.
function degenerate(r: Requirement): string | undefined {
  if (!r.fact) return 'no fact, so this requirement matches no agent.'
  if (!KNOWN_OPERATORS.includes(r.operator)) {
    return 'the console does not know this operator; it may not match what you expect.'
  }

  switch (r.operator) {
    case 'in':
      return (r.values ?? []).length === 0 ? 'no values, so this matches no agent.' : undefined
    case 'equals':
      return r.value === undefined ? 'no value, so this matches no agent.' : undefined
    case 'matches':
      // globMatches('') compiles to /^$/, so this is not "nothing" - it is the
      // agents whose fact is the empty string, which is a different claim.
      return r.value === undefined
        ? 'no pattern, so this matches only an empty fact value.'
        : undefined
    case 'not_equals':
      // `value !== r.value` against an undefined r.value is true for every
      // agent, present fact or not. The row reads as a filter and filters
      // nothing, which is the one misreading on this card that is dangerous.
      return r.value === undefined
        ? 'no value, so this excludes nothing and narrows nothing.'
        : undefined
    case 'exists':
      return undefined
  }
}
