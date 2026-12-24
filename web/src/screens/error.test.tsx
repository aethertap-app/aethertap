import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ErrorBoundary, ErrorScreen } from '@/screens/error'

describe('the error screen', () => {
  it('says what broke and where, and links to the places that take reports', () => {
    const page = renderToStaticMarkup(<ErrorScreen error={new Error('No queue')} path="/prints/1" />)
    expect(page).toContain('No queue')
    expect(page).toContain('/prints/1')
    expect(page).toContain('github.com/aethertap-app/aethertap/issues')
    expect(page).toContain('discord.gg/')
  })

  it('stands for anything thrown, even nothing', () => {
    expect(ErrorBoundary.getDerivedStateFromError(undefined).failed).not.toBeNull()
    expect(renderToStaticMarkup(<ErrorScreen error="plain words" path="/" />)).toContain('plain words')
  })
})
