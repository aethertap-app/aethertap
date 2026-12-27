import type { AppState } from '@/lib/app'

/** The interface's own version, read from web/package.json at build time; the rest of that file
 * stays out of the bundle. */
declare const __APP_VERSION__: string

export const VERSION: string = __APP_VERSION__

/** What updates the server, as the README says it. */
export const UPDATE_COMMAND = 'docker compose pull && docker compose up -d'

/** Raise it together with a page that needs something new from the app. */
export const APP_NEEDED = '0.0.1'

/** Whether `a` is older than `b`, three parts each, compared as numbers. */
export function olderThan(a: string, b: string): boolean {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    const x = left[i] ?? 0
    const y = right[i] ?? 0
    if (x !== y) return x < y
  }
  return false
}

/** Whether the app is too old for what the pages ask of it: false until the app has a server,
 * then true when it sends no version or one older than [APP_NEEDED]. */
export function appIsBehind(state: AppState): boolean {
  if (state.server === null) return false
  return state.version === undefined || olderThan(state.version, APP_NEEDED)
}
