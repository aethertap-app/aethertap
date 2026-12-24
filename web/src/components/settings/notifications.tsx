import { Bell } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Box, Notice } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { change, native, useApp } from '@/lib/app'

const KINDS = [
  { kind: 'prints', title: 'Prints sent to you', help: 'Notify when someone sends you a print.' },
  { kind: 'games', title: 'Games to accept', help: 'Notify when someone saves a game you participated in.' },
] as const

/** The app refuses in words of its own. */
const say = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error))

/** What the Android app tells the user about while it is closed, and the way to Android's own settings
 * while those block it. */
export function Notifications() {
  const { notices } = useApp()
  const [busy, setBusy] = useState(false)
  // Android also calls them off before it ever asked, so that alone is no news.
  const [tried, setTried] = useState(false)
  if (!notices) return <Notice>This version of the app cannot notify you yet. Install the newest one.</Notice>
  const choose = async (kind: string, on: boolean) => {
    setBusy(true)
    setTried(true)
    try {
      await change('notices', { kind, on })
    } catch (error) {
      say(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Box title="Notifications" icon={Bell}>
      {notices.blocked && !busy && (tried || KINDS.some(({ kind }) => notices[kind])) ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm">
          <p className="min-w-0 grow text-wait">Notifications are off for Aethertap in Android.</p>
          <Button variant="outline" className="min-h-11" onClick={() => void native('noticeSettings').catch(say)}>
            Open Android settings
          </Button>
        </div>
      ) : null}
      <div className="divide-y divide-line">
        {KINDS.map(({ kind, title, help }) => (
          <label key={kind} className="flex min-h-16 items-center gap-4 px-4 py-2.5">
            <span className="min-w-0 grow">
              <span className="block text-sm font-medium text-ink">{title}</span>
              <span className="block text-xs text-ink-dim">{help}</span>
            </span>
            <Switch checked={notices[kind]} disabled={busy} onCheckedChange={(on) => void choose(kind, on)} />
          </label>
        ))}
      </div>
    </Box>
  )
}
