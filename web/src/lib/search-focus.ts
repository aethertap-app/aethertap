/**
 * What pressing Search on a phone does to the page: take focus out of the search box, so the
 * on-screen keyboard closes, and bring the first result back to the top when the page was scrolled
 * away from it. The real page passes the live document and the results' anchor; the split out lets
 * the pair be tested without a browser.
 */
export function settleAfterSearch({
  scrolled,
  active,
  anchor,
}: {
  /** Whether the page is scrolled away from the top. */
  scrolled: boolean
  /** The focused element, if any. */
  active: HTMLElement | null
  /** The element the results begin at, if they are on screen. */
  anchor: Element | null
}) {
  active?.blur()
  if (scrolled) anchor?.scrollIntoView()
}
