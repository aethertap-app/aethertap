import { LogOut } from 'lucide-react'

import { LeaveAsk } from '@/components/app-parts'
import { Card } from '@/components/ui/card'
import { useSignOut } from '@/lib/api'
import { useLeaveAsk } from '@/lib/app'

/** The foot of Settings on a phone, which has no sidebar to hold it. */
export function AccountRows() {
  const signOut = useSignOut()
  const ask = useLeaveAsk(() => signOut.mutate())
  return (
    <Card className="gap-0 overflow-hidden bg-surface py-0 shadow-raised md:hidden">
      <button
        type="button"
        onClick={ask.ask}
        className="flex min-h-13 w-full items-center gap-3.5 px-4 text-left text-base text-ink outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <LogOut aria-hidden className="size-4.5 shrink-0 text-ink-faint" />
        Sign out
      </button>
      <LeaveAsk ask={ask} />
    </Card>
  )
}
