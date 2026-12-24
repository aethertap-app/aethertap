import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Plus, RefreshCw } from 'lucide-react'

import { Dialog, DialogFrame } from '@/components/ui/dialog'
import { WindowHeader } from '@/components/ui/window-header'

/** The shared frame as a dialog draws it. The portal around a real dialog renders nothing on the
 * server, so the test renders the frame inside the Root, which is what supplies its context. */
function renderFrame(children: React.ReactNode, props: { title: string; description?: string }) {
  return renderToStaticMarkup(
    <Dialog open>
      <DialogFrame icon={Plus} bodyClassName="p-0" {...props}>
        {children}
      </DialogFrame>
    </Dialog>,
  )
}

describe('the shared window header', () => {
  it('keeps the title and the closing X in the header, outside the scrolling body', () => {
    const html = renderFrame(<p>the body</p>, { title: 'New deck' })
    const split = html.indexOf('data-slot="dialog-body"')
    const header = html.slice(0, split)
    const body = html.slice(split)

    // The title and the X sit in the header bar...
    expect(header).toContain('data-slot="window-header"')
    expect(header).toContain('New deck')
    expect(header).toContain('data-slot="dialog-close"')
    expect(header).toContain('>Close<')
    // ...and not in the body that scrolls, so the X never scrolls away with it.
    expect(body).not.toContain('New deck')
    expect(body).not.toContain('dialog-close')
    expect(body).toContain('the body')
  })

  it('wears the panel header look: tinted bar, line under, accent icon, dim uppercase title', () => {
    const html = renderFrame(<p>the body</p>, { title: 'New deck', description: 'A description.' })
    const header = html.slice(0, html.indexOf('data-slot="dialog-body"'))
    expect(header).toContain('bg-raised/40')
    expect(header).toContain('border-b border-line')
    expect(header).toContain('lucide-plus')
    expect(header).toContain('text-accent')
    expect(header).toContain('text-ink-dim')
    expect(header).toContain('uppercase')
    // The description stays at the top of the body, not in the header.
    expect(html.slice(html.indexOf('data-slot="dialog-body"'))).toContain('A description.')
    expect(header).not.toContain('A description.')
  })

  it('draws the opening button icon and any window actions beside the X', () => {
    const html = renderToStaticMarkup(
      <WindowHeader
        icon={RefreshCw}
        title="Combos"
        actions={<button type="button">Refresh</button>}
        close={<button type="button">Close</button>}
      />,
    )
    expect(html).toContain('lucide-refresh-cw')
    expect(html).toContain('Refresh')
    // The action sits before the closing X, at the header's right end.
    expect(html.indexOf('Refresh')).toBeLessThan(html.indexOf('>Close<'))
  })
})
