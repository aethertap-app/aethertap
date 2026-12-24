import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Button } from '@/components/ui/button'

describe('a busy button', () => {
  it('says its job, stays focusable and is marked busy rather than disabled', () => {
    const html = renderToStaticMarkup(
      <Button disabled busy busyLabel="Exporting 3 / 9">
        Export PDF
      </Button>,
    )
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain(' disabled=""')
    expect(html).toContain('Exporting 3 / 9')
    expect(html).not.toContain('Export PDF')
    expect(html).toContain('busy-card')
  })

  it('is itself when idle', () => {
    const idle = renderToStaticMarkup(<Button disabled>Save</Button>)
    expect(idle).toContain(' disabled=""')
    expect(idle).not.toContain('aria-busy')
  })
})
