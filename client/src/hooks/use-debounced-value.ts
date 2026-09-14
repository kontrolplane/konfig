import { useEffect, useState } from 'react'

// useDebouncedValue returns value after it has stopped changing for `delay` ms.
// Used to debounce search inputs so a request fires per pause, not per keystroke.
//
// The first render answers the value as given rather than after one delay: a
// query keyed on it would otherwise spend its first `delay` ms fetching the
// unfiltered list and then immediately re-fetch, which is a skeleton on arrival
// for a page that had nothing to wait for.
//
// Intended for the primitives a filter is made of - a string, a number, a
// boolean, a date stamp. A value with a fresh identity on every render (an
// object or array literal) restarts the timer on every render and never
// settles; hoist or memoise it at the call site instead.
export function useDebouncedValue<T>(value: T, delay = 300): T {
  return useDebouncedValueWithStatus(value, delay)[0]
}

// The same debounce, plus whether the value handed back is currently behind the
// one passed in.
//
// Separate rather than a change to `useDebouncedValue`'s return type, because
// every call site reads that as a bare value. The flag is what lets a filtered
// list show §1's background-activity marker honestly during the pause: for
// those `delay` ms the query has not been re-keyed yet, so `isFetching` is
// false and the table is showing results for a filter the operator has already
// typed past.
export function useDebouncedValueWithStatus<T>(value: T, delay = 300): [T, boolean] {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    // Nothing to wait for. Without this guard every mount, and every re-render
    // at a settled value, armed a timer whose only job was to set the state to
    // what it already held - harmless in itself, because React bails out on an
    // identical update, but it also meant there was no moment at which the hook
    // was provably idle, which is what the flag below has to report.
    if (Object.is(debounced, value)) return

    const timer = setTimeout(() => setDebounced(value), delay)
    // Cleared on every value and delay change as well as on unmount. Without
    // the cleanup a fast typist leaves one live timer per keystroke, each of
    // which still fires its setState - into a component that may be gone, and
    // in an order the browser is under no obligation to keep. StrictMode's
    // double invoke of this effect is the same mechanism: arm, clear, arm.
    return () => clearTimeout(timer)
  }, [debounced, value, delay])

  return [debounced, !Object.is(debounced, value)]
}
