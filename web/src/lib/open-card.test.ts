import { describe, expect, it, vi } from 'vitest'
import { leave, mayOpen, scrollToDialogTop, take } from '@/lib/open-card'

/** The dialog and the element inside it, as stubs: no DOM exists under vitest. */
const elementIn = (box: { scrollTo: ReturnType<typeof vi.fn> } | null) => ({ closest: () => box }) as unknown as Element

describe('scrollToDialogTop', () => {
  it('scrolls the dialog the element sits in back to the top', () => {
    const box = { scrollTo: vi.fn() }
    scrollToDialogTop(elementIn(box))
    expect(box.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })
  it('does nothing when no dialog surrounds the element', () => {
    expect(() => scrollToDialogTop(elementIn(null))).not.toThrow()
    expect(() => scrollToDialogTop(null)).not.toThrow()
  })
})

describe('the card the dialogs hold', () => {
  const first = {}
  const second = {}
  it('lets the first dialog show a card and keeps the second off it', () => {
    take(['card-1'], first)
    expect(mayOpen('card-1', first)).toBe(true)
    expect(mayOpen('card-1', second)).toBe(false)
    leave(first)
    expect(mayOpen('card-1', second)).toBe(true)
  })
  it('leaves a card no dialog holds to whoever asks for it', () => {
    expect(mayOpen('card-2', first)).toBe(true)
  })
  it('opens nothing with no card in the address', () => {
    expect(mayOpen(null, first)).toBe(false)
  })
})
