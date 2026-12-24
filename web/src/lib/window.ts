/**
 * Shared window pieces: the header classes every window and panel bar wears, and the focus rule
 * for opening one. They live here, not in a component file, so component files export components
 * only (oxlint `only-export-components`).
 */

/** The tinted bar, shared by the dialog and sheet headers and the settings Panel header. */
export const windowHeaderClass = 'flex shrink-0 items-center gap-2.5 bg-raised/40 px-4 py-2.5'
/** The small violet icon at the left of a header. */
export const windowIconClass = 'size-3.5 shrink-0 text-accent'
/** The small uppercase dim title; it truncates so a long name never pushes the X out. */
export const windowTitleClass = 'min-w-0 truncate text-xs font-semibold tracking-wider text-ink-dim uppercase'
/** The closing X in a header: a plain icon button, 44 px to touch on a phone. */
export const windowCloseClass =
  'grid size-8 shrink-0 place-items-center rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none max-md:size-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4'

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Focus the first focusable thing in a window's body when it opens, so the owner lands on what they
 * will act on (a name field, a textarea) rather than the header's close button, which now sits
 * first in the DOM. Falls back to the header's own controls when the body holds nothing focusable.
 */
export function focusFirstInBody(content: HTMLElement | null) {
  if (!content) return
  const header = content.querySelector('[data-slot="window-header"]')
  const all = Array.from(content.querySelectorAll<HTMLElement>(FOCUSABLE))
  const target = all.find((el) => !header || !header.contains(el)) ?? all[0]
  ;(target ?? content).focus()
}
