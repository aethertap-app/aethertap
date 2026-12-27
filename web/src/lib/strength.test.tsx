import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { StrengthBar } from '@/components/password-strength'
import { checkPasswordStrength, probe, verdictFor, type Strength } from '@/lib/strength'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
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

  it('asks about the text after the pause and sets its answer', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: unknown, init?: { body?: unknown }) => {
        asked.push((JSON.parse(String(init?.body)) as { candidate: string }).candidate)
        return { ok: true, status: 200, json: async () => ({ score: 4, problems: [] }) }
      }),
    )
    const set = vi.fn()
    const stop = probe('typed', undefined, set)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toEqual(['typed'])
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith({ text: 'typed', strength: { score: 4, problems: [] } })
    stop()
  })

  it('drops an answer that arrives after the text changed', async () => {
    vi.useFakeTimers()
    // The first ask stays open until this test answers it.
    let answerOld!: (strength: Strength) => void
    const oldAnswer = new Promise<Strength>((resolve) => {
      answerOld = resolve
    })
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: unknown, init?: { body?: unknown }) => {
        const { candidate } = JSON.parse(String(init?.body)) as { candidate: string }
        asked.push(candidate)
        const answer: Promise<Strength> = candidate === 'abc' ? oldAnswer : Promise.resolve({ score: 4, problems: [] })
        return answer.then((strength) => ({ ok: true, status: 200, json: async () => strength }))
      }),
    )
    const set = vi.fn()
    // The first probe, then the text changes before its answer arrives.
    const stopOld = probe('abc', undefined, set)
    await vi.advanceTimersByTimeAsync(1000)
    stopOld()
    const stopNew = probe('abcd', undefined, set)
    await vi.advanceTimersByTimeAsync(1000)
    // The newer answer is the one kept.
    expect(asked).toEqual(['abc', 'abcd'])
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith({ text: 'abcd', strength: { score: 4, problems: [] } })
    // The older answer arrives late: it must not replace the newer one.
    answerOld({ score: 1, problems: ['Too easy to guess.'] })
    await vi.advanceTimersByTimeAsync(0)
    expect(set).toHaveBeenCalledTimes(1)
    stopNew()
  })

  it('asks nothing when the text changes before the pause', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const set = vi.fn()
    const stop = probe('abc', undefined, set)
    stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetch).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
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
