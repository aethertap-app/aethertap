import { useCallback, useEffect, useRef, useState } from 'react'

/** How long a window stays after its job is done, so its button is seen saying so, in ms. It is under
 * the time the button keeps its done label. */
const CLOSE_MS = 1200
/** How long the orange star stays where a menu's button lights up, in ms. */
const GLINT_MS = 1600

/** Closes a window a moment after its job is `done`: the button says so first, in place of a pop-up
 * once the window is gone. Closing it by hand in that moment cancels the wait. */
export function useCloseWhenDone(done: boolean, close: () => void) {
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => latest.current(), CLOSE_MS)
    return () => clearTimeout(timer)
  }, [done])
}

/** A short light for a button whose menu did the job: whether it is lit, and how to light it. */
export function useGlint(): [boolean, () => void] {
  const [lit, setLit] = useState(false)
  useEffect(() => {
    if (!lit) return
    const timer = setTimeout(() => setLit(false), GLINT_MS)
    return () => clearTimeout(timer)
  }, [lit])
  return [lit, useCallback(() => setLit(true), [])]
}
