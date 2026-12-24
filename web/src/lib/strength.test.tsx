import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { StrengthBar } from '@/components/password-strength'
import { checkPasswordStrength, verdictFor } from '@/lib/strength'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the strength probe', () => {
  it('asks the server about the candidate and answers with its verdict', async () => {
    const sent: { path: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { body?: unknown }) => {
        sent.push({ path: String(path), body: String(init?.body) })
        return { ok: true, status: 200, json: async () => ({ score: 4, problems: [] }) }
      }),
    )
    const strength = await checkPasswordStrength('woven slate violets! 42')
    expect(sent).toEqual([
      {
        path: '/api/auth/password/strength',
        body: '{"candidate":"woven slate violets! 42"}',
      },
    ])
    expect(strength).toEqual({ score: 4, problems: [] })
  })

  it('believes a verdict only for the text it was asked about', () => {
    const strong = { score: 4, problems: [] }
    const weak = { score: 1, problems: ['Too easy to guess.'] }
    expect(verdictFor(null, 'anything')).toEqual({ strength: null, ok: false })
    expect(verdictFor({ text: 'typed', strength: weak }, 'typed now')).toEqual({ strength: null, ok: false })
    expect(verdictFor({ text: 'typed', strength: weak }, 'typed')).toEqual({ strength: weak, ok: false })
    expect(verdictFor({ text: 'typed', strength: strong }, 'typed')).toEqual({ strength: strong, ok: true })
  })
})

describe('the strength bar', () => {
  it('says nothing is checked before the server has answered', () => {
    const html = renderToStaticMarkup(<StrengthBar strength={null} />)
    expect(html).toContain('Strength not checked yet')
    expect(html).not.toContain('bg-good')
    expect(html).not.toContain('bg-wait')
    expect(html).not.toContain('bg-bad')
  })
  it('fills the score in segments and names what is still wrong, in the server words', () => {
    const html = renderToStaticMarkup(<StrengthBar strength={{ score: 1, problems: ['Use at least 12 characters'] }} />)
    expect(html).toContain('Strength 1 of 4')
    expect(html).toContain('bg-wait')
    expect(html).toContain('Use at least 12 characters')
    const strong = renderToStaticMarkup(<StrengthBar strength={{ score: 4, problems: [] }} />)
    expect(strong).toContain('Strength 4 of 4')
    expect(strong).toContain('bg-good')
    expect(strong).not.toContain('bg-wait')
  })
})
