import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('custom distribution identity', () => {
  it('preserves upstream branding in a normal build', async () => {
    vi.stubEnv('VITE_CUSTOM_DISTRIBUTION', '')
    const identity = await import('./custom-distribution')
    expect(identity.isCustomDistribution).toBe(false)
    expect(identity.distributionName).toBe('BookOrbit')
  })

  it('binds the modified distribution to its exact corresponding source', async () => {
    vi.stubEnv('VITE_CUSTOM_DISTRIBUTION', 'synology')
    vi.stubEnv('VITE_CUSTOM_SOURCE_COMMIT', 'a'.repeat(40))
    vi.stubEnv('VITE_CUSTOM_MODIFICATION_DATE', '2026-12-01')
    const identity = await import('./custom-distribution')
    expect(identity.distributionName).toBe('BookOrbit')
    expect(identity.customSourceUrl).toBe(`https://github.com/MorningTider/bookorbit/tree/${'a'.repeat(40)}`)
    expect(identity.modificationDate).toBe('2026-12-01')
  })

  it('does not interpolate an invalid source revision into a URL', async () => {
    vi.stubEnv('VITE_CUSTOM_SOURCE_COMMIT', '../untrusted')
    const identity = await import('./custom-distribution')
    expect(identity.customSourceUrl).toBe('https://github.com/MorningTider/bookorbit/tree/codex/bookorbit-custom')
  })
})
