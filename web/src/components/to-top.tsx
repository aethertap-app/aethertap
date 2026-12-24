import { ArrowUp } from 'lucide-react'
import { useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

/** The way back up a long page, once about a screen of it is scrolled away. It stands over whatever
 * bar the page has at its foot, whose room `--foot` holds, and beside a side column that stays in the window. */
export function ToTop() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const look = () => setShown(window.scrollY > window.innerHeight)
    look()
    window.addEventListener('scroll', look, { passive: true })
    window.addEventListener('resize', look)
    return () => {
      window.removeEventListener('scroll', look)
      window.removeEventListener('resize', look)
    }
  }, [])
  return (
    <button
      type="button"
      aria-label="Back to the top"
      onClick={() => {
        const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' })
      }}
      className={cn(
        'fixed right-[calc(1rem+var(--side,0rem))] bottom-[calc(1.5rem+var(--foot,0rem)+var(--edge-bottom))] z-40 grid size-11 place-items-center rounded-full border border-line-strong bg-raised text-ink shadow-overlay transition-[opacity,visibility,background-color] outline-none hover:bg-accent-bg focus-visible:ring-2 focus-visible:ring-ring',
        !shown && 'invisible opacity-0',
      )}
    >
      <ArrowUp aria-hidden className="size-4.5" />
    </button>
  )
}
