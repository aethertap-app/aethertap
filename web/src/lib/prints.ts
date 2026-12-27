import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { ApiError, api, errorText, queryClient, refetchWhenIdle, type Sheet } from '@/lib/api'
import { mpcImage, type CardView } from '@/lib/decks'

export interface MpcArt {
  id: string
  name: string
  dpi: number
  source: string
}

export interface Slot {
  card: string
  face: 0 | 1
  art: MpcArt | null
  /** The user picked this art or printing themselves; a search never changes it. */
  by_hand?: boolean
  /** The last search found nothing for this card, which still prints its Scryfall picture. */
  not_found?: boolean
}

export interface Print {
  id: number
  name: string
  deck_id: number | null
  updated_at: number
  preset_id: number | null
  sheet: Sheet
  slots: (Slot | null)[]
  cards: Record<string, CardView>
  /** How many copies of each printing's card the user has printed in all, whatever the printing; a
   * card never printed is not in it. */
  printed: Record<string, number>
  /** How many copies of each printing's card the user has exported in all, by the same rule and
   * kept apart from the printed ones; a card never exported is not in it. */
  exported: Record<string, number>
  /** Set on a print somebody sent to the user, which is never changed. */
  received?: { from: string | null; waiting: boolean } | null
}

export interface PrintSummary {
  id: number
  name: string
  deck_id: number | null
  updated_at: number
  cards: number
  sheets: number
  cover: string | null
  /** Cards with no art to print; an export stops on them. */
  no_art: number
}

export const PRINTS = ['prints'] as const
export const printKey = (id: number) => ['print', id] as const

export function usePrints() {
  return useQuery({ queryKey: PRINTS, queryFn: () => api<PrintSummary[]>('/api/prints') })
}

export function usePrint(id: number) {
  return useQuery({
    queryKey: printKey(id),
    queryFn: () => api<Print>(`/api/prints/${id}`),
    // Opening a print always waits for the server's copy; with the server out of reach the app
    // answers with the one kept on the device.
    gcTime: 0,
  })
}

/** A sheet's slots: one entry per slot, empty slots as null. */
export type Slots = (Slot | null)[]

/** The moment the open print was taken in at, by print id, and the cards, art and layout that
 * went with it, not the draft on screen: every save of the page carries the moment, read when the
 * save is sent, and the answers to the page's own saves take it in again with what they commit. */
export interface Moment {
  at: number
  slots: Slots
  sheet: Sheet
}

const moments = new Map<number, Moment>()

/** The page takes the print in: opening it, the Reload of a refusal, or an answer to one of its
 * own saves. */
export function takePrint(id: number, print: Pick<Print, 'updated_at' | 'slots' | 'sheet'>) {
  moments.set(id, { at: print.updated_at, slots: print.slots, sheet: print.sheet })
}

/** The moment the print is held at, with the content it was taken in or saved at. */
export function momentOf(id: number): Moment | undefined {
  return moments.get(id)
}

/** A read of the print moves the moment on when it carries the cards, art and layout the page last
 * took in or saved, and a moment newer than the one held; the moment never moves back, and a read
 * whose content differs leaves the print to another device, so the moment stays. */
export function takeRead(id: number, read: Pick<Print, 'updated_at' | 'slots' | 'sheet'>): void {
  const held = moments.get(id)
  if (!held || read.updated_at <= held.at) return
  if (!slotsEqual(read.slots, held.slots)) return
  if (!sheetsEqual(read.sheet, held.sheet)) return
  moments.set(id, { at: read.updated_at, slots: held.slots, sheet: held.sheet })
}

/** Whether two layouts hold the same content, whatever the order of their fields: the server's
 * answer may list them in another order than the page holds them. */
function sheetsEqual(a: Sheet, b: Sheet): boolean {
  return JSON.stringify(withSortedKeys(a)) === JSON.stringify(withSortedKeys(b))
}

/** The value with every object's keys put in order, so two hold the same content and stringify
 * alike. */
function withSortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withSortedKeys)
  if (typeof value !== 'object' || value === null) return value
  const entries = Object.entries(value).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
  return Object.fromEntries(entries.map(([key, item]) => [key, withSortedKeys(item)]))
}

/** The changes of the cards, art and layout carry the moment the print was taken in at, so a
 * print changed on another device is refused rather than written over; the name does not. */
export type PrintChange = Partial<Pick<Print, 'name' | 'sheet' | 'slots' | 'preset_id'>>

const nameOnly = (change: PrintChange) =>
  change.slots === undefined && change.sheet === undefined && change.preset_id === undefined

/** The answer to one of the page's saves. A rename is never refused, so its answer may hold another
 * device's cards: it counts as a read. */
function takeAnswer(id: number, print: Print, change: PrintChange) {
  if (nameOnly(change)) takeRead(id, print)
  else takePrint(id, print)
}

/** What every save of a print runs with: the saves go one after the other, the moment is read
 * when the save is sent, and the answer moves the moment on. */
function printSave(id: number) {
  return {
    mutationKey: printKey(id),
    // The saves of one print go one after the other, so each carries the moment the one before it
    // left the server at.
    scope: { id: `print-${id}` },
    mutationFn: (change: PrintChange) =>
      api<Print>(`/api/prints/${id}`, {
        method: 'PATCH',
        // The cards, art and layout carry the moment; the name does not.
        body: nameOnly(change) ? change : { ...change, updated_at: moments.get(id)?.at },
      }),
    onSuccess: (print: Print, change: PrintChange) => takeAnswer(id, print, change),
  }
}

/** The layout on screen is saved first, so the export uses it as shown: the save takes its turn
 * with the page's saves, and its answer moves the moment on. A refusal is told by the caller. */
export async function saveSheet(printId: number, sheet: Sheet): Promise<void> {
  await queryClient.getMutationCache().build(queryClient, printSave(printId)).execute({ sheet })
}

/** A change applies on screen at once and is saved behind it; a refusal puts the print back. The
 * Reload of a refusal of a print changed on another device runs `onReload`, which reads the print
 * again; until it is pressed the art not saved stays on screen. */
export function usePrintChange(id: number, onReload?: () => void) {
  return useMutation(printChangeOptions(id, onReload))
}

/** What a print's changes run with, out of the hook so a test can drive them without React. The
 * changes carry the print's name, so a save of another deck or print never counts against them. */
export function printChangeOptions(id: number, onReload?: () => void) {
  const save = printSave(id)
  return {
    ...save,
    onMutate: async (change: PrintChange) => {
      await queryClient.cancelQueries({ queryKey: printKey(id) })
      const before = queryClient.getQueryData<Print>(printKey(id))
      if (before) queryClient.setQueryData(printKey(id), { ...before, ...change })
      return { before }
    },
    onError: (error: unknown, _change: PrintChange, context: { before?: Print } | undefined) => {
      // The print changed on another device: the server's words, with a Reload that reads the
      // print again. The art not saved stays on screen until it is pressed, so nothing newer is
      // read in before then.
      if (error instanceof ApiError && error.status === 409) {
        if (context?.before && queryClient.isMutating({ mutationKey: printKey(id) }) <= 1)
          queryClient.setQueryData(printKey(id), context.before)
        toast.error(error.message, onReload ? { action: { label: 'Reload', onClick: onReload } } : undefined)
        return
      }
      // A refusal while newer changes are on their way must not write the old print back over
      // them: the print is read from the server once the last one ends.
      if (context?.before && queryClient.isMutating({ mutationKey: printKey(id) }) <= 1)
        queryClient.setQueryData(printKey(id), context.before)
      else if (context?.before) refetchWhenIdle(printKey(id))
      toast.error(errorText(error))
    },
    onSuccess: (print: Print, change: PrintChange) => {
      // The answer moves the moment on; a newer change may be on its way, so only the last answer
      // is kept in the cache.
      takeAnswer(id, print, change)
      if (queryClient.isMutating({ mutationKey: printKey(id) }) <= 1) queryClient.setQueryData(printKey(id), print)
      void queryClient.invalidateQueries({ queryKey: PRINTS })
    },
  }
}

/** Counts the saved print's cards as printed once more. The answer names the mark, so it can be
 * taken back. */
export const markPrinted = (id: number) =>
  api<{ mark: number; print: Print }>(`/api/prints/${id}/printed`, { method: 'POST' })

export const unmarkPrinted = (id: number, mark: number) =>
  api<Print>(`/api/prints/${id}/printed/${mark}`, { method: 'DELETE' })

/** Puts a print's new counts in place. Other prints hold the same cards, so they are read again. */
export function settleCounts(print: Print) {
  queryClient.setQueryData(printKey(print.id), print)
  void queryClient.invalidateQueries({ queryKey: ['print'], predicate: (q) => q.queryKey[1] !== print.id })
}

function artEqual(a: MpcArt | null, b: MpcArt | null) {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id && a.name === b.name && a.dpi === b.dpi && a.source === b.source
}

function slotEqual(a: Slot | null, b: Slot | null) {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.card === b.card &&
    a.face === b.face &&
    Boolean(a.by_hand) === Boolean(b.by_hand) &&
    Boolean(a.not_found) === Boolean(b.not_found) &&
    artEqual(a.art, b.art)
  )
}

/** Whether two slot lists hold the same slots in the same order. */
export function slotsEqual(a: Slots, b: Slots) {
  return a.length === b.length && a.every((s, i) => slotEqual(s, b[i] ?? null))
}

/** Whether the on-screen draft differs from the saved slots. */
export function draftUnsaved(draft: Slots, saved: Slots) {
  return !slotsEqual(draft, saved)
}

/** Whether leaving the print asks about art not saved. A print just deleted does not ask: its art
 * goes with it, and staying would keep the user on a print that no longer exists. */
export function leaveAsks(deleted: boolean, unsaved: boolean, moved: boolean): boolean {
  return !deleted && unsaved && moved
}

/** The slots with one dragged to a new place: the dragged slot takes the place it is dropped on
 * and the others shift, in either direction; dropping on the empty slot after the last card puts
 * it last; dropping on itself leaves them as they are. */
export function moveSlot<T>(slots: readonly T[], from: number, to: number): T[] {
  if (from === to) return [...slots]
  const next = [...slots]
  const moved = next.splice(from, 1)
  next.splice(to, 0, ...moved)
  return next
}

/** The least the sheet wheel listener needs of its element, so a test can drive it without a DOM. */
export interface WheelHost {
  addEventListener(type: 'wheel', listener: (event: WheelEvent) => void, options: { passive: boolean }): void
  removeEventListener(type: 'wheel', listener: (event: WheelEvent) => void): void
}

/** Ctrl and the wheel zoom the sheets, as in a document viewer. React's onWheel is passive, so the
 * browser zooms the page too; this attaches the native listener with passive switched off, so the
 * page scrolls without Ctrl as before. Answers the removal for the unmount. */
export function wheelZoom(host: WheelHost, onZoom: (factor: number) => void): () => void {
  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    onZoom(event.deltaY < 0 ? 1.1 : 1 / 1.1)
  }
  host.addEventListener('wheel', onWheel, { passive: false })
  return () => host.removeEventListener('wheel', onWheel)
}

/** The image a slot prints, for the preview: MPC Autofill art when chosen, else the printing's
 * face picture. Null when the slot has no MPC art and Scryfall has no picture of the face, which
 * the sheet shows as a placeholder. */
export function slotImage(slot: Slot, card: CardView | undefined) {
  if (slot.art) return mpcImage(slot.art)
  const src = (slot.face === 1 ? card?.back_image : card?.image) ?? null
  return src ? square(src) : null
}

/** Art from here up is green in the art picker. */
export const GOOD_DPI = 1200
/** The resolution of Scryfall's pictures at card size, as the server counts it. */
const SCRYFALL_DPI = 300

/** The resolution of the art a slot prints: the art's, or Scryfall's when it has none. */
export function slotDpi(slot: Slot): number {
  return slot.art ? slot.art.dpi : SCRYFALL_DPI
}

/** Whether the export will upscale art of this resolution, by the server's own rule. */
export function willUpscale(dpi: number, sheet: Sheet) {
  return sheet.ai.enabled && (sheet.ai.apply === 'all' || dpi < sheet.dpi)
}

/** The resolutions a print can be set to; the automatic DPI rounds to one of these. */
export const RESOLUTIONS = [300, 600, 900, 1200, 1800, 2400]

/** The DPI a print follows the art's: the highest DPI of the art the slots print, rounded down
 * to a resolution, so the best art always matches. Null when the print holds no card, and it
 * keeps its own DPI then. */
export function autoDpi(slots: Slots): number | null {
  let top = 0
  for (const s of slots) {
    if (!s) continue
    const dpi = slotDpi(s)
    if (dpi > top) top = dpi
  }
  if (top === 0) return null
  return RESOLUTIONS.findLast((r) => r <= top) ?? 300
}

/** The automatic DPI never goes under this while the export upscales art. */
const AUTO_UPSCALE_MIN_DPI = 1200

/** The sheet with its DPI following the art picked, while it is automatic. */
export function withAutoDpi(sheet: Sheet, slots: Slots): Sheet {
  if (!sheet.dpi_auto) return sheet
  let dpi = autoDpi(slots) ?? sheet.dpi
  if (sheet.ai.enabled) dpi = Math.max(dpi, AUTO_UPSCALE_MIN_DPI)
  return dpi === sheet.dpi ? sheet : { ...sheet, dpi }
}

/** The least DPI of a print whose DPI follows its art: its own DPI would rise with the art found,
 * and the next search would then turn down the art that set it. */
const AUTO_MIN_DPI = 600

/** The least DPI art is found at: the one chosen, else the print's own. */
export const minDpi = (sheet: Sheet) => sheet.art.min_dpi ?? (sheet.dpi_auto ? AUTO_MIN_DPI : sheet.dpi)

/** How good a slot's art is at the print's DPI: `matching` at the print's DPI or above, `lower`
 * below it, and null only for a null slot. */
export function slotQuality(slot: Slot | null, sheet: Sheet): 'matching' | 'lower' | null {
  if (!slot) return null
  return slotDpi(slot) >= sheet.dpi ? 'matching' : 'lower'
}

/** The face names of the cards with no art to print, each name once, in slot order: the faces
 * Scryfall has no picture of and that hold no MPC art. An export or the queue will not take a
 * print whose list is not empty. */
export function missingArt(print: Pick<Print, 'slots' | 'cards'>): string[] {
  const missing: string[] = []
  for (const slot of print.slots) {
    if (!slot) continue
    if (slotImage(slot, print.cards[slot.card]) !== null) continue
    const card = print.cards[slot.card]
    const name = card ? faceName(slot, card) : ''
    if (!missing.includes(name)) missing.push(name)
  }
  return missing
}

/** A card a search found nothing for, or that has no picture at all, as the print's page lists
 * it. */
export interface UnfoundCard {
  /** The face's name, each name once. */
  name: string
  /** The first slot of the card in the print. */
  index: number
  /** The sheet the slot is on, counted from 1. */
  sheet: number
  /** False when the card has no picture to print at all. */
  picture: boolean
}

/** The cards a search found nothing for (`not_found`) or that have no picture at all, one entry
 * per face name, in slot order. */
export function unfoundCards(print: Pick<Print, 'slots' | 'cards'>, perSheet: number): UnfoundCard[] {
  const out: UnfoundCard[] = []
  const seen = new Set<string>()
  for (const [index, slot] of print.slots.entries()) {
    if (!slot) continue
    const image = slotImage(slot, print.cards[slot.card])
    if (!slot.not_found && image !== null) continue
    const card = print.cards[slot.card]
    const name = card ? faceName(slot, card) : ''
    if (seen.has(name)) continue
    seen.add(name)
    out.push({ name, index, sheet: Math.floor(index / perSheet) + 1, picture: image !== null })
  }
  return out
}

/** The card as it is cut: its printing's picture with the rounded corners filled with the
 * border, a JPG the server makes once and keeps. */
function square(src: string) {
  return `${src}${src.includes('?') ? '&' : '?'}square=true`
}

export const isToken = (c: CardView) =>
  c.layout === 'token' || c.layout === 'double_faced_token' || c.type_line.startsWith('Token')

/** The name a slot's face goes by, for searching MPC Autofill. */
export function faceName(slot: Slot, card: CardView) {
  const faces = card.name.split(' // ')
  return faces[slot.face] ?? card.name
}

/** The most characters a line of the sheet's placeholder holds. */
const PLACEHOLDER_LINE = 26

/** A card's name broken into lines for the sheet's placeholder, as many words as fit each. */
export function wrapName(name: string): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of name.split(' ')) {
    if (line && line.length + 1 + word.length > PLACEHOLDER_LINE) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)
  return lines
}
