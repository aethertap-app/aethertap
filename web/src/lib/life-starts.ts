import { useCallback, useEffect, useRef, useState } from 'react'

import type { Game } from '@/lib/game'
import { changeStarts } from '@/lib/game-table'

/** How long a running change stays after the last one. */
const CHANGE_MS = 3000

/** The life each running change started from, gone three seconds after the seat's last change. `note`
 * takes the game before and after a change. */
export function useLifeStarts() {
  const [starts, setStarts] = useState<Record<number, number>>({})
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const running = timers.current
    return () => {
      for (const t of running.values()) clearTimeout(t)
    }
  }, [])
  const note = useCallback((before: Game, after: Game) => {
    const { moved } = changeStarts({}, before, after)
    if (moved.length === 0) return
    setStarts((now) => changeStarts(now, before, after).starts)
    for (const seat of moved) {
      clearTimeout(timers.current.get(seat))
      timers.current.set(
        seat,
        setTimeout(() => {
          timers.current.delete(seat)
          setStarts((now) => {
            const rest = { ...now }
            delete rest[seat]
            return rest
          })
        }, CHANGE_MS),
      )
    }
  }, [])
  const clear = useCallback(() => setStarts({}), [])
  return { starts, note, clear }
}
