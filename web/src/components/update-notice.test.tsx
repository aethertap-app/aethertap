import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { UpdateNotice, UpdateSteps, type Newer } from '@/components/update-notice'
import { UPDATE_COMMAND } from '@/lib/version'

beforeEach(() => vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) }))

function notice(admin: boolean, newer: Newer | null) {
  const client = new QueryClient()
  client.setQueryData(['me'], { is_admin: admin })
  client.setQueryData(['update'], newer)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <UpdateNotice />
    </QueryClientProvider>,
  )
}

describe('UpdateNotice', () => {
  it('shows only while a newer version is out, and only to an admin', () => {
    const newer = { version: '9.0.0', notes: [] }
    expect(notice(true, newer)).toContain('aria-label="Aethertap 9.0.0 is out"')
    expect(notice(true, null)).toBe('')
    expect(notice(false, newer)).toBe('')
  })
  it('gives the command, and what changed when the release says so', () => {
    const steps = (notes: string[]) => renderToStaticMarkup(<UpdateSteps notes={notes} />)
    const command = UPDATE_COMMAND.replaceAll('&', '&amp;')
    expect(steps(['Decks open faster'])).toContain('Decks open faster')
    expect(steps([])).toContain(command)
    expect(steps([])).not.toContain('What changed')
  })
})
