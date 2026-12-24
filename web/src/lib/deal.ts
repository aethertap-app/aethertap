/** Deal's ref: on arrival, starts the card from its grid's top-left corner, as the brand kit deals.
 *  Far cards fly at most 600 px, so a long page never throws one across the screen. */
export function dealFrom(el: HTMLElement | null) {
  const grid = el?.closest('.grid')
  if (!el || !grid) return
  const a = el.getBoundingClientRect()
  const b = grid.getBoundingClientRect()
  el.style.setProperty('--dx', String(Math.min(a.left - b.left, 600) + 20))
  el.style.setProperty('--dy', String(Math.min(a.top - b.top, 600) + 20))
}
