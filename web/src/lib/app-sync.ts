/** Keeps the interface in step with the Android app: what it reads again when the server is back, and
 * what it says when something happened behind it. Nothing here runs in a browser. */

import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { queryClient, sessionEnded } from '@/lib/api'
import { inApp, onApp, takeOpening, useApp, type AppState } from '@/lib/app'
import { closeTop } from '@/lib/back'

/** Whether what the page shows may be older than what the server holds now. */
export const isBehind = (now: AppState, before: AppState) =>
  (before.offline && !now.offline) || now.waiting.length < before.waiting.length

export function followApp() {
  if (!inApp) return
  // The app asks the page what Back should close; the page answers with what it closed.
  window.aethertapBack = closeTop
  onApp((now, before) => {
    if (now.server !== before.server) {
      queryClient.clear()
      return
    }
    // The session ended while changes waited: the last user's data leaves the memory, and the
    // page asks again who is signed in, which shows the sign-in screen.
    if (now.ended && !before.ended) void sessionEnded()
    if (now.refused && now.refused !== before.refused) toast.error(now.refused)
    if (isBehind(now, before)) void queryClient.invalidateQueries()
  })
}

/** A deck made while offline gets its real number from the server: a page open on it moves there.
 * A tap's path, in the state's `open`, opens the page once too. */
export function useSettledDeck() {
  const { settled, open } = useApp()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const id = /^\/decks\/(-\d+)$/.exec(pathname)?.[1]
    const real = id === undefined ? undefined : settled[id]
    if (real !== undefined) void navigate(`/decks/${real}`, { replace: true })
  }, [pathname, settled, navigate])
  // A path the app handed over stays in the page until it has gone there, and opens once; the
  // state that follows it cannot take the path away.
  useEffect(() => {
    const path = takeOpening()
    if (path) void navigate(path)
  }, [open, navigate])
}
