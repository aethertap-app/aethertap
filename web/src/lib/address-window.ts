import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'

/** What an opening leaves in the entry's state: a close steps back over an entry only when it
 * carries the mark. */
type Marked = { opened?: boolean }

/** How a close leaves the entry it stands on. */
type CloseWay = 'back' | 'replace' | 'none'

/** The decision on its own, so it can be tested: step back over the entry the opening added when
 * the address carries the mark; take the parameter out in place when it does not, as with an
 * address opened directly, from a link or a reload elsewhere; and do nothing when this very entry
 * was already closed, so a fast double tap on the X does not go back twice. */
export function closeWay(mark: boolean, key: string, closed: string | null): CloseWay {
  if (closed === key) return 'none'
  if (mark) return 'back'
  return 'replace'
}

/** A window kept in the address, as `?card=`, `?story=`, `?slot=` and `?art=` keep theirs: opening
 * adds an entry carrying the mark, so closing steps back over it and the window does not come back
 * on the next Back. */
export function useAddressWindow(param: string) {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  /** The entry a close last stepped over, so a second close of it does nothing. The address moving
   * on forgets it, so Forward back to that entry closes it again. */
  const closed = useRef<string | null>(null)
  useEffect(() => {
    closed.current = null
  }, [location.key])

  /** Puts the window in the address. One already there is replaced, keeping the entry's state, so
   * one close always closes; a new one pushes, carrying the mark. `then` adjusts the address in
   * the same step, as the story list drops the card when it opens. */
  const open = (value: string, then?: (p: URLSearchParams) => void) => {
    setParams(
      (p) => {
        p.set(param, value)
        then?.(p)
        return p
      },
      params.has(param) ? { replace: true, state: location.state } : { state: { ...location.state, opened: true } },
    )
  }

  /** Changes the window's own parameter in place, keeping the state so the mark survives. */
  const swap = (value: string, then?: (p: URLSearchParams) => void) => {
    setParams(
      (p) => {
        p.set(param, value)
        then?.(p)
        return p
      },
      { replace: true, state: location.state },
    )
  }

  /** Leaves the entry the window opened: steps back over it when it carries the mark, else takes
   * the parameter out in place. `then` adjusts the address on the way out, where there is one. */
  const close = (then?: (p: URLSearchParams) => void) => {
    const state = location.state as Marked | null
    const way = closeWay(state?.opened === true, location.key, closed.current)
    if (way === 'none') return
    closed.current = location.key
    if (way === 'back') navigate(-1)
    else
      setParams(
        (p) => {
          p.delete(param)
          then?.(p)
          return p
        },
        { replace: true, state: location.state },
      )
  }

  return { value: params.get(param), open, swap, close }
}
