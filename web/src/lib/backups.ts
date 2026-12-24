import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { isoDate } from '@/lib/dates'

export const BACKUPS = ['backups'] as const

const DAY = 86_400

export interface Backup {
  name: string
  size: number
  created_at: number
}

export interface Backups {
  /** Whether a passphrase is set; nothing is backed up until one is. */
  on: boolean
  keep: number
  /** The last failure, until a backup succeeds. */
  failed: { error: string; at: number } | null
  /** Newest first. */
  backups: Backup[]
}

export const PASSPHRASE_MIN = 12
/** The `autocomplete` of a passphrase field. As a password, a browser would offer to save it over the
 * account's own saved password; a code is never saved. */
export const PASSPHRASE_FIELD = 'one-time-code'
export const KEEP_MAX = 365

export function useBackups() {
  return useQuery({ queryKey: BACKUPS, queryFn: () => api<Backups>('/api/backups') })
}

export const makeBackup = () => api<Backups>('/api/backups', { method: 'POST' })

/** The passphrase goes in the body, as one line before the file, so no proxy logs it. */
export const restoreBackup = (file: File, passphrase: string) =>
  api<void>('/api/backups/restore', {
    method: 'POST',
    body: new Blob([`${JSON.stringify(passphrase)}\n`, file], { type: 'application/octet-stream' }),
  })

/** A file's size in MB with one decimal, never 0. */
export const sizeText = (bytes: number) => `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`

export interface BackupDay {
  date: string
  weekday: string
  day: number
  state: 'kept' | 'failed' | 'none'
}

/** The last seven days by the calendar, today last, and whether a backup of each is kept. */
export function lastDays({ backups, failed }: Backups, now = Date.now()): BackupDay[] {
  const kept = new Set(backups.map((b) => isoDate(b.created_at)))
  const failedOn = failed ? isoDate(failed.at) : null
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now)
    // Noon, so a day that is 23 or 25 hours long is still one day.
    d.setHours(12, 0, 0, 0)
    d.setDate(d.getDate() - 6 + i)
    const date = isoDate(d.getTime() / 1000)
    return {
      date,
      weekday: d.toLocaleDateString('en', { weekday: 'short' }),
      day: d.getDate(),
      state: kept.has(date) ? 'kept' : date === failedOn ? 'failed' : 'none',
    }
  })
}

/** When the server makes the next one: a day after the newest, at its hourly check. */
export function nextText(backups: Backup[], now = Date.now()): string {
  const due = backups[0] ? backups[0].created_at + DAY : 0
  if (due * 1000 <= now) return 'Next one within the hour'
  return isoDate(due) === isoDate(now / 1000) ? 'Next one today' : 'Next one tomorrow'
}
