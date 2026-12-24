import { describe, expect, it } from 'vitest'

import type { AppState } from '@/lib/app'
import { APP_NEEDED, VERSION, appIsBehind, olderThan } from '@/lib/version'

const state = (change: Partial<AppState> = {}): AppState => ({
  server: 'http://192.168.0.2:8380',
  offline: false,
  waiting: [],
  refused: null,
  settled: {},
  pictures: 0,
  ...change,
})

describe('versions', () => {
  it('compares three-part versions as numbers', () => {
    expect(olderThan('0.0.9', '0.0.10')).toBe(true)
    expect(olderThan('0.0.10', '0.0.9')).toBe(false)
    expect(olderThan('0.0.1', '0.0.1')).toBe(false)
    expect(olderThan('1.2.3', '1.2.4')).toBe(true)
  })

  it('is behind without a version, once the app has a server', () => {
    expect(appIsBehind(state())).toBe(true)
    expect(appIsBehind(state({ version: '0.0.0' }))).toBe(true)
    expect(appIsBehind(state({ version: APP_NEEDED }))).toBe(false)
    expect(appIsBehind(state({ version: '9.0.0' }))).toBe(false)
  })

  it('is not behind before the app has a server', () => {
    expect(appIsBehind(state({ server: null }))).toBe(false)
    expect(appIsBehind(state({ server: null, version: '0.0.0' }))).toBe(false)
  })

  it('carries the version of the interface', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
