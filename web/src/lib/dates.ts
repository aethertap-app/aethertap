const pad = (n: number) => String(n).padStart(2, '0')

/** A Unix-seconds timestamp as a local ISO date: YYYY-MM-DD. */
export function isoDate(unix: number): string {
  const d = new Date(unix * 1000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** A Unix-seconds timestamp as a day in words, for one that is near: 31 December. */
export function dayText(unix: number): string {
  return new Date(unix * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}

/** A Unix-seconds timestamp as a local ISO date and time: YYYY-MM-DD HH:MM, 24 hour. */
export function isoDateTime(unix: number): string {
  const d = new Date(unix * 1000)
  return `${isoDate(unix)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** A Unix-milliseconds moment as a local time of day: HH:MM, 24 hour. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** How long ago, in words, for things read at a glance: "5 hours ago", "yesterday", "3 days ago"; past
 * two months, the date. Days go by the calendar, not by 24 hours. */
export function agoText(unix: number, now = Date.now()): string {
  const minutes = Math.floor((now - unix * 1000) / 60_000)
  if (minutes < 1) return 'just now'
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'} ago`
  if (minutes < 60) return count(minutes, 'minute')
  const day = (ms: number) => new Date(ms).setHours(12, 0, 0, 0)
  const days = Math.round((day(now) - day(unix * 1000)) / 86_400_000)
  if (days === 0 || minutes < 6 * 60) return count(Math.floor(minutes / 60), 'hour')
  if (days === 1) return 'yesterday'
  if (days < 14) return count(days, 'day')
  if (days < 60) return count(Math.floor(days / 7), 'week')
  return isoDate(unix)
}
