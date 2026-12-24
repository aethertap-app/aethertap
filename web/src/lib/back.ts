/** Android's Back, as the page sees it: Escape sent to whatever is open on top. Every Radix layer
 * (dialog, alert dialog, sheet, menu, select, popover) closes on Escape, topmost first, and
 * prevents the event when it does, so the answer says whether there was anything to close. */

declare global {
  interface Window {
    /** What the app runs on Back: closes the topmost open thing, and answers whether it did. */
    aethertapBack?: () => boolean
  }
}

export function closeTop(): boolean {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  const target = document.activeElement ?? document.body
  target?.dispatchEvent(event)
  return event.defaultPrevented
}
