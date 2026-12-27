import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { EndGame } from '@/components/end-game'

const render = (over?: Partial<React.ComponentProps<typeof EndGame>>) =>
  renderToStaticMarkup(
    <EndGame
      seats={[
        { name: 'Ana', colour: 'slate', life: 27, out: false },
        { name: 'Bren', colour: 'moss', life: 3, out: true },
      ]}
      busy={false}
      error={null}
      kept={false}
      onSave={() => {}}
      onDone={() => {}}
      {...over}
    />,
  )

describe('End game', () => {
  it('offers every seat and a draw, and saves nothing before one is picked', () => {
    const html = render()
    expect(html).toContain('Ana wins')
    expect(html).toContain('>27<')
    expect(html).toContain('>Out<')
    expect(html).toContain('Draw')
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Save game</)
  })
  it('says so when the server gave no answer, and offers only the way back', () => {
    const html = render({ kept: true })
    expect(html).toContain('The game is kept on this device and sent later.')
    expect(html).toContain('>Back to Games<')
    expect(html).not.toContain('Save game')
  })
  it('shows why the server refused', () => {
    expect(render({ error: 'No such seat' })).toContain('No such seat')
  })
})
