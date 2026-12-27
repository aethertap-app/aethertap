import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { settled, type Deck } from '@/lib/decks'

/** What sharing one deck answers. */
export interface ShareInfo {
  /** The share code: one line of text. */
  code: string
}
/** What reading a pasted code says it holds. */
export interface Inspected {
  name: string
  author: string
  /** How many cards the code holds: the sum of the copies on every board. */
  cards: number
}
export const shareKey = (id: number) => ['share', id] as const
/** The deck's share code, read fresh every time the Share window opens: nothing is kept
 * after it closes, so a code from before a deck changed is never shown or drawn. */
export function useShare(id: number) {
  return useQuery({
    queryKey: shareKey(id),
    queryFn: () => api<ShareInfo>(`/api/decks/${id}/share`),
    gcTime: 0,
  })
}
/** Reads a pasted code: its name, format, author and card count. Writes nothing. */
export function inspectCode(code: string): Promise<Inspected> {
  return api('/api/share/inspect', { method: 'POST', body: { code } })
}
/** Imports a pasted code as a new deck of the signed in user, and opens it. */
export async function importCode(code: string): Promise<Deck> {
  const deck = await api<Deck>('/api/share/import', { method: 'POST', body: { code } })
  settled(deck)
  return deck
}
/** Copies text to the clipboard. False where there is no clipboard (plain HTTP leaves it out),
 * so the caller selects the field and says so. */
export async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
/** Copies the picture as a PNG. False where there is no clipboard at all, as on plain HTTP, so the
 * caller can say what to do instead; a clipboard that refuses throws. */
export async function copyPicture(make: () => Promise<Blob>): Promise<boolean> {
  if (!navigator.clipboard) return false
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': make() })])
  return true
}
