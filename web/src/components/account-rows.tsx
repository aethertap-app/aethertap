import { Heart, LogOut, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { SupportWindow } from '@/components/support-window'
import { Card } from '@/components/ui/card'
import { useSignOut } from '@/lib/api'
import { SUPPORT_LINKS } from '@/lib/support'

/** The foot of Settings: the way to support Aethertap, once there is one, and on a phone, which has no
 * sidebar, what the sidebar holds at its foot. */
export function AccountRows() {
  const signOut = useSignOut()
  const [supporting, setSupporting] = useState(false)
  return (
    <>
      {SUPPORT_LINKS.length > 0 ? (
        <Card className="gap-0 overflow-hidden bg-surface py-0 shadow-raised">
          <Row icon={Heart} label="Support Aethertap" onClick={() => setSupporting(true)} />
        </Card>
      ) : null}
      <Card className="gap-0 overflow-hidden bg-surface py-0 shadow-raised md:hidden">
        <Row icon={LogOut} label="Sign out" onClick={() => signOut.mutate()} />
      </Card>
      {supporting ? <SupportWindow links={SUPPORT_LINKS} onClose={() => setSupporting(false)} /> : null}
    </>
  )
}

function Row({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-13 w-full items-center gap-3.5 px-4 text-left text-base text-ink outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <Icon aria-hidden className="size-4.5 shrink-0 text-ink-faint" />
      {label}
    </button>
  )
}
