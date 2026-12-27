import { afterEach, describe, expect, it, vi } from 'vitest'

import { openPrintCode } from '@/lib/print-code'
import { sheet } from '@/lib/test-fixtures'

describe('openPrintCode', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('says Aethertap was updated when the printing code is gone', async () => {
    // The worker reads the printing code with a sync file reader before it asks for it.
    vi.stubGlobal('FileReaderSync', class {})
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }))
    await expect(openPrintCode(sheet())).rejects.toThrow('Aethertap was updated. Reload the page.')
  })
})
