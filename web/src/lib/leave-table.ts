import { useCallback, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { leaveWay } from '@/lib/game-table'

/** Leaves the table, played or watched: steps back over its entry when that carries the Games mark, so Back
 * never meets the table or New game again, and takes the entry's place with Games when it does not. A
 * second call does nothing, so two quick taps never go back two pages. */
export function useLeaveTable() {
  const navigate = useNavigate()
  const { state } = useLocation()
  const left = useRef(false)
  return useCallback(() => {
    if (left.current) return
    left.current = true
    if (leaveWay(state) === 'back') navigate(-1)
    else navigate('/games', { replace: true })
  }, [state, navigate])
}
