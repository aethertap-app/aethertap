import { useEffect, useState } from 'react'
import { useAddressWindow } from '@/lib/address-window'
import type { CardView } from '@/lib/decks'

/** The card open in the dialog, kept in the address as `?card=<id>`; the page's other
 * parameters stay, so closing lands where you were. */
/** Where the last press was, so the card dialog grows out of the card that was clicked. */
let lastPress = { x: 0, y: 0, at: 0 }
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => (lastPress = { x: e.clientX, y: e.clientY, at: Date.now() }), true)
}
/** Sets the dialog's growing point: the press just made, or the focused card when the keyboard opened it. */
function markOrigin() {
  let { x, y } = lastPress
  if (Date.now() - lastPress.at > 1000 && document.activeElement) {
    const r = document.activeElement.getBoundingClientRect()
    x = r.left + r.width / 2
    y = r.top + r.height / 2
  }
  document.documentElement.style.setProperty('--cx', `${x}px`)
  document.documentElement.style.setProperty('--cy', `${y}px`)
}

export function useOpenCard() {
  const win = useAddressWindow('card')
  return {
    id: win.value,
    open: (id: string) => {
      markOrigin()
      win.open(id)
    },
    close: win.close,
  }
}
/** Which dialog holds each card id, as the dialogs on the page took them. */
const held = new Map<string, object>()
/** Takes every card a dialog can show; one another dialog holds is left to it. */
export function take(ids: string[], owner: object) {
  for (const id of ids) if (!held.has(id)) held.set(id, owner)
}
/** Lets go of the cards a dialog no longer shows. */
export function leave(owner: object) {
  for (const [id, who] of held) if (who === owner) held.delete(id)
}
/** Whether a dialog may open the card: nobody holds it, or it is this dialog's. */
export function mayOpen(id: string | null, owner: object) {
  return id !== null && (!held.has(id) || held.get(id) === owner)
}
/**
 * Which cards this dialog may open. Every preview on a page is driven by the one `?card=`
 * parameter, so a card two of them can show would open twice; the first dialog to take it keeps it.
 */
export function useCardDialog(cards: CardView[]) {
  // A token of this dialog's own, kept for as long as it is mounted.
  const [owner] = useState(() => ({}))
  const ids = cards.map((c) => c.id).join(',')
  useEffect(() => {
    take(ids ? ids.split(',') : [], owner)
    return () => leave(owner)
  }, [ids, owner])
  return (id: string | null) => mayOpen(id, owner)
}

/** Scroll the open card dialog's body back to the top, so a print picked far down a phone's one
 * long page shows its picture again. Only the body scrolls; the header and the page behind stay put. */
export function scrollToDialogTop(el: Element | null) {
  const box = el?.closest('[data-slot="dialog-body"]')
  if (box) box.scrollTo({ top: 0, behavior: 'smooth' })
}
