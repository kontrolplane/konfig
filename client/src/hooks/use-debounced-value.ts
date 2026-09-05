import { useEffect, useState } from 'react'

// useDebouncedValue returns value after it has stopped changing for `delay` ms.
// Used to debounce search inputs so a request fires per pause, not per keystroke.
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(t)
  }, [value, delay])
  return debounced
}
