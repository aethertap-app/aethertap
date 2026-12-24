/** Dark or light: what the page wears. The account keeps the choice, this device keeps the last one worn
 * for the sign in screen, and public/look.js reads it before the first paint. */
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText, ME, queryClient, type Me } from '@/lib/api'
import { inApp, native } from '@/lib/app'

export type Look = Me['look'] & string

const KEPT = 'look'

export const isLight = (look: Look | null, deviceDark: boolean) => look === 'light' || (look !== 'dark' && !deviceDark)

const device = typeof window === 'undefined' ? null : window.matchMedia?.('(prefers-color-scheme: dark)')
let worn: Look | null = null
let held = 0

function draw() {
  const light = held === 0 && isLight(worn, device?.matches ?? true)
  document.documentElement.dataset.look = light ? 'light' : 'dark'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#F1EDF6' : '#1B0C1D')
}

/** Puts a look on and keeps it for the next time this device opens the app. */
export function wear(look: Look) {
  worn = look
  try {
    localStorage.setItem(KEPT, look)
  } catch {
    // No storage: it holds until the page closes.
  }
  draw()
  // The launch screen and the system bars; an app older than this has no such command.
  if (inApp) void native('look', { look }).catch(() => undefined)
}

/** The live game's table is dark in every look: dark from here until the answer is called. */
export function holdDark(): () => void {
  held += 1
  draw()
  return () => {
    held -= 1
    draw()
  }
}

/** Starts from what this device wore last, and follows the device when it changes. */
export function openLook() {
  try {
    worn = localStorage.getItem(KEPT) as Look | null
  } catch {
    // No storage: the device decides.
  }
  draw()
  device?.addEventListener('change', draw)
}

/** The choice shows at once and is saved behind it; the app wears whatever `me` says. */
export function useSaveLook() {
  return useMutation({
    mutationFn: (look: Look) => api('/api/auth/look', { method: 'PUT', body: { look } }),
    onMutate: (look) => {
      const before = queryClient.getQueryData<Me>(ME)
      if (before) queryClient.setQueryData(ME, { ...before, look })
      return { before }
    },
    onError: (error, _look, context) => {
      if (context?.before) queryClient.setQueryData(ME, context.before)
      toast.error(errorText(error))
    },
  })
}
