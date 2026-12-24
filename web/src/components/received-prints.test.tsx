import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { expect, it } from 'vitest'

import { ReceivedPrints } from '@/components/received-prints'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RECEIVED, type ReceivedPrint } from '@/lib/received'

const sent = (change: Partial<ReceivedPrint>): ReceivedPrint => ({
  id: 1,
  name: 'Riders',
  from: 'marco',
  sent_at: 1_764_000_000,
  waiting: true,
  sheets: 5,
  cards: 100,
  dpi: 1200,
  preset: 'Default',
  queued: false,
  exported_at: null,
  ...change,
})

function render(list: ReceivedPrint[]) {
  const client = new QueryClient()
  client.setQueryData(RECEIVED, list)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <ReceivedPrints />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('is there only with something in it: one to answer, one to queue again or delete', () => {
  expect(render([])).toBe('')
  const html = render([
    sent({}),
    sent({ id: 2, name: 'Goblins', from: null, waiting: false, exported_at: 1_764_000_000 }),
  ])
  expect(html).toContain('From marco, 5 sheets')
  expect(html).toContain('>New<')
  expect(html).toContain('From a deleted user, exported <span class="whitespace-nowrap">2025-')
  expect(html).toContain('>Queue<')
  expect(html).toContain('aria-label="Delete Goblins"')
  expect(html).not.toContain('aria-label="Delete Riders"')
})
