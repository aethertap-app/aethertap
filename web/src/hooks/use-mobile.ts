import * as React from 'react'

const MOBILE_BREAKPOINT = 768
const QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(QUERY)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

export function useIsMobile() {
  // The same snapshot for a server render: Aethertap only ever renders in the browser, and the
  // static markup tests use it to pick a phone or a desktop layout.
  const matches = () => window.matchMedia(QUERY).matches
  return React.useSyncExternalStore(subscribe, matches, matches)
}
