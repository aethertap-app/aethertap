import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PrintQueuePanel, StoppedReason } from '@/components/print-queue'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DECKS, type DeckSummary } from '@/lib/decks'
import { PRINT_QUEUE, exportPrints, type QueuePrint, type QueueSteps } from '@/lib/print-queue'

/** What the panel is on: a computer, or a phone, a tablet or the app. */
const device = vi.hoisted(() => ({ computer: true }))
vi.mock('@/lib/exporting', async (original) => ({
  ...(await original<typeof import('@/lib/exporting')>()),
  get canExport() {
    return device.computer
  },
}))
afterEach(() => {
  device.computer = true
})

/** A deck for the panel to name a print with. */
const bed: DeckSummary = {
  id: 1,
  name: 'Test bed',
  author: 'admin',
  format: 'commander',
  updated_at: 1_764_000_000,
  cards: 60,
  cover: null,
  tags: [],
}

/** The panel as it renders with the given queue and decks; `null` leaves the queue unread. */
function renderPanel(queue: QueuePrint[] | null, decks: DeckSummary[] = [bed]): string {
  const client = new QueryClient()
  if (queue) client.setQueryData(PRINT_QUEUE, queue)
  client.setQueryData(DECKS, decks)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <PrintQueuePanel />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Print queue panel', () => {
  it('does not say the queue is empty while it is read', () => {
    const html = renderPanel(null)
    expect(html).toContain('Reading the queue')
    expect(html).not.toContain('Nothing in the queue')
    expect(html).not.toContain('Export queue')
  })

  it('says why when the queue cannot be read, instead of an empty queue', () => {
    const client = new QueryClient()
    // A read that failed after one that worked; the panel says why, not that the queue is empty.
    client
      .getQueryCache()
      .build(client, { queryKey: PRINT_QUEUE })
      .setState({ status: 'error', error: new Error('Could not reach the server'), data: [] })
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TooltipProvider>
            <PrintQueuePanel />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(html).toContain('Could not reach the server')
    expect(html).not.toContain('Nothing in the queue')
  })

  it('says so in one line and offers no Export while nothing is queued', () => {
    const html = renderPanel([])
    expect(html).toContain('Print queue')
    expect(html).toContain('Nothing in the queue. Add a print from its page.')
    expect(html).not.toContain('Export queue')
    expect(html).not.toContain('Waiting')
  })

  it('offers no Export on a phone, and says where to', () => {
    device.computer = false
    const html = renderPanel([{ id: 1, name: 'Urza sheet', deck_id: 1, queued_at: 1_764_000_000_000 }])
    expect(html).toContain('Urza sheet')
    expect(html).toContain('Exporting is only available on desktop.')
    expect(html).not.toContain('Export queue')
  })

  it('shows each queued print waiting, by its name and its deck, with a Remove and one Export', () => {
    const html = renderPanel([
      { id: 1, name: 'Urza sheet', deck_id: 1, queued_at: 1_764_000_000_000 },
      { id: 2, name: 'Tavy sheet', deck_id: 1, queued_at: 1_764_000_001_000 },
    ])
    expect(html).toContain('Urza sheet')
    expect(html).toContain('Tavy sheet')
    // Each print says its deck and waits its turn.
    expect(html).toContain('Test bed')
    expect((html.match(/>Waiting</g) ?? []).length).toBe(2)
    expect(html).toContain('aria-label="Remove Urza sheet from the queue"')
    expect(html).toContain('href="/prints/1"')
    expect(html).toContain('Export queue')
  })

  it('shows a running print on the card it is on, with its bar', async () => {
    // A run whose export stops halfway, on a step the queue names.
    const print: QueuePrint = {
      id: 3,
      name: 'Stalled sheet',
      deck_id: null,
      queued_at: 1_764_000_000_000,
    }
    let release: () => void = () => {}
    const steps: QueueSteps = {
      list: async () => [print],
      exportOne: async (_print, onProgress) => {
        onProgress({ step: 'upscaling', done: 2, total: 4, part: 0 })
        await new Promise<void>((done) => {
          release = done
        })
      },
      remove: async () => {},
    }
    const run = exportPrints([print], true, steps)
    // Let the run reach its step before the panel is drawn.
    await new Promise((done) => setTimeout(done, 0))
    const html = renderPanel([print])
    expect(html).toContain('Upscaling 2 / 4')
    expect(html).toContain('aria-label="Exporting Stalled sheet"')
    expect(html).not.toContain('>Waiting<')
    release()
    await run
  })

  it('keeps a failed print queued and says why, in red, instead of Waiting', async () => {
    const print: QueuePrint = {
      id: 42,
      name: 'Bad sheet',
      deck_id: null,
      queued_at: 1_764_000_000_000,
    }
    const steps: QueueSteps = {
      list: async () => [print],
      exportOne: async () => {
        throw new Error('No art to print for: Sol Ring')
      },
      remove: async () => {},
    }
    await exportPrints([print], true, steps)
    const html = renderPanel([print])
    // The reason stands where Waiting was, each card on its own line.
    expect(html).toContain('No art to print for:')
    expect(html).toContain('Sol Ring')
    expect(html).not.toContain('Waiting')
    // The print stays queued, and the queue can be tried again.
    expect(html).toContain('Bad sheet')
    expect(html).toContain('Export queue')
  })
})

describe('the reason an export stopped', () => {
  it('lists the cards apart at "; ", which no card name holds', () => {
    const html = renderToStaticMarkup(<StoppedReason text="No art to print for: Krenko, Mob Boss; Sol Ring" />)
    expect(html).toContain('No art to print for:')
    // One card whose name holds a comma stays one line.
    expect(html).toContain('Krenko, Mob Boss')
    expect(html).toContain('>Sol Ring</span>')
  })
})
