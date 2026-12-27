import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { SupportWays } from '@/components/support-window'
import { Dialog } from '@/components/ui/dialog'
import { KO_FI, WALLETS } from '@/lib/support'

vi.mock('radix-ui', async (real) => {
  const radix = await real<typeof import('radix-ui')>()
  return { ...radix, Dialog: { ...radix.Dialog, Description: (props: React.ComponentProps<'p'>) => <p {...props} /> } }
})

describe('Support Aethertap', () => {
  it('shows every place, each address whole', () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <SupportWays />
      </Dialog>,
    )
    expect(html).toContain(`href="${KO_FI}"`)
    const text = html.replace(/<[^>]+>/g, '')
    for (const { name, address } of WALLETS) {
      expect(text).toContain(address)
      expect(html).toContain(`QR code of the ${name} address`)
      expect(html).toContain(`Copy the ${name} address`)
    }
  })
})
