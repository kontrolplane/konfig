// The console's one QueryClient, and the defaults that every read in the app
// inherits.
//
// It lives here rather than inline in main.tsx for two reasons. main.tsx calls
// createRoot at import time, so anything that wanted to assert on these
// defaults - a test, or the auth gate below - would have to mount the whole
// application to reach them. And the gate in app/routes.tsx needs this exact
// instance to drop a signed-out session's data, which it cannot get from a
// client constructed inside the entry module.

import { QueryClient } from '@tanstack/react-query'

import { isRetryable } from '@/lib/api'

// Whether a failed read is worth attempting again.
//
// Exported so it can be asserted on directly: the retry policy is behaviour
// that never renders, and the alternative is a test that waits out real timers
// to find out what the console does when the controlplane is down.
export function shouldRetryRead(failureCount: number, error: unknown): boolean {
  // *What* is worth retrying is lib/api's judgement, not this file's, and it is
  // deliberately not re-derived here. `isRetryable` is false for every 4xx that
  // says the request itself is wrong - the session is gone (401), the caller is
  // not a manager (403), the object is not there (404) - because re-sending an
  // identical request cannot change any of those answers.
  //
  // For a 401 it would be worse than useless: lib/api clears the auth cookie
  // and navigates to /login on the first one, so retrying means more clears and
  // more navigations aimed at a document that is already leaving, while the
  // operator watches a spinner instead of arriving at the sign-in screen.
  //
  // It is also false for anything that is not an ApiError at all - a throw from
  // a `select`, a bug in a transform - which is a bug in the console and retries
  // into the identical bug three times before showing it.
  if (!isRetryable(error)) return false

  // A transport failure, a 5xx, a 408 or a 429 gets exactly one more attempt,
  // at the default 1s delay.
  //
  // Rejected: v5's default of three retries with exponential backoff, which
  // puts 1s + 2s + 4s of skeleton in front of every error panel in the console.
  // A controlplane that is simply down then reads as seven seconds of loading
  // followed by a failure, which is the slowest possible way to tell an operator
  // that the thing they came to check is unreachable. Backoff exists to keep a
  // herd of clients off a struggling server; the herd here is a handful of
  // operator tabs, and the 5-10s refetchInterval most of these queries carry is
  // already retrying forever in the background. The in-band retry only has to
  // cover a single dropped connection, and one attempt covers that.
  return failureCount < 1
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetryRead,

      // v5 defaults staleTime to 0, which marks data stale the instant it
      // arrives. Against the polling this console does that means every mount
      // fires its own fetch on top of the poll: clicking into an agent and
      // clicking back re-reads /agents immediately, and the dashboard and the
      // fleet list share one query key, so moving between them did it twice.
      //
      // 30s is chosen against how the console is navigated, not against the
      // poll. staleTime gates only mount and focus refetches, never
      // refetchInterval, so a polling surface still updates every 5-10s
      // whatever this says; what it buys is that tabbing around an agent's
      // detail page, or between the dashboard and the list, serves the data
      // already on screen instead of re-requesting it. Anything older than 30s
      // still refetches on arrival, which is the case that actually matters.
      //
      // Rejected: matching the 10s poll interval. It sounds tidy and is not -
      // it means any navigation more than ten seconds after the last fetch
      // refetches, which is most navigations, so it barely improves on 0.
      staleTime: 30_000,

      // Left on, and stated rather than inherited, because on a polling console
      // this looks redundant and is not. refetchIntervalInBackground defaults to
      // false, so the interval timer keeps ticking but skips the fetch whenever
      // the document is unfocused. An operator who leaves the console on a
      // second monitor for ten minutes therefore comes back to ten-minute-old
      // fleet status, and with no focus refetch the first fresh answer is a
      // whole interval away. "every agent online" from ten minutes ago is the
      // one reading a fleet console must not serve.
      //
      // It is cheap only because of the staleTime above: a focus refetch passes
      // through the same staleness gate as a mount refetch, so alt-tabbing twice
      // in a minute costs nothing.
      refetchOnWindowFocus: true,

      // Not set here: throwOnError. Routing every failed read to the route error
      // boundary would collapse the five states the console is built on - one
      // panel whose request failed would take the whole page down, and the
      // in-page ListError/DetailError copy that names the controlplane is the
      // more useful of the two readings. The boundary is for a page that could
      // not render, not for a query that did not answer.
    },
    mutations: {
      // Already the v5 default, and stated because it is the one default here
      // that would be dangerous to inherit silently. A mutation in this console
      // dispatches work: a converge fans out over NATS to every matching agent,
      // and a retried POST is a second fan-out, not a second read.
      retry: 0,
    },
  },
})
