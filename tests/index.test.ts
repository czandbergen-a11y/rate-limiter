import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RateLimiter, rateLimitFetch, getGlobalLimiter, resetGlobalLimiter } from '../src/index.js'

// ─── helpers ────────────────────────────────────────────────────────────────

/** Build a limiter with a controlled clock so tests don't need real sleeps. */
function fastLimiter(rpsLimit: number, burst?: number) {
  return new RateLimiter({ rpsLimit, burst, envPrefix: null })
}

// ─── RateLimiter ─────────────────────────────────────────────────────────────

describe('RateLimiter — construction', () => {
  it('defaults to 10 RPS, burst = RPS', () => {
    const l = new RateLimiter({ envPrefix: null })
    const s = l.getStatus()
    expect(s.rpsLimit).toBe(10)
    expect(s.burst).toBe(10)
    expect(s.enabled).toBe(true)
  })

  it('respects explicit rpsLimit and burst', () => {
    const l = new RateLimiter({ rpsLimit: 5, burst: 20, envPrefix: null })
    const s = l.getStatus()
    expect(s.rpsLimit).toBe(5)
    expect(s.burst).toBe(20)
  })

  it('defaults burst to rpsLimit when not specified', () => {
    const l = new RateLimiter({ rpsLimit: 7, envPrefix: null })
    expect(l.getStatus().burst).toBe(7)
  })

  it('can be disabled at construction', () => {
    const l = new RateLimiter({ enabled: false, envPrefix: null })
    expect(l.getStatus().enabled).toBe(false)
  })
})

describe('RateLimiter — env var prefix', () => {
  afterEach(() => {
    delete process.env['MYAPP_RPS']
    delete process.env['MYAPP_BURST']
    delete process.env['MYAPP_ENABLED']
  })

  it('reads config from the given prefix', () => {
    process.env['MYAPP_RPS'] = '3'
    process.env['MYAPP_BURST'] = '6'
    const l = new RateLimiter({ envPrefix: 'MYAPP' })
    expect(l.getStatus().rpsLimit).toBe(3)
    expect(l.getStatus().burst).toBe(6)
  })

  it('envPrefix: null skips env vars entirely, falls back to defaults', () => {
    process.env['MYAPP_RPS'] = '99'
    const l = new RateLimiter({ envPrefix: null })
    expect(l.getStatus().rpsLimit).toBe(10) // default, not 99
  })

  it('ENABLED=false disables the limiter', () => {
    process.env['MYAPP_ENABLED'] = 'false'
    const l = new RateLimiter({ envPrefix: 'MYAPP' })
    expect(l.getStatus().enabled).toBe(false)
  })
})

describe('RateLimiter — tryAcquire (non-blocking)', () => {
  it('succeeds while tokens remain', () => {
    const l = fastLimiter(3) // burst = 3
    expect(l.tryAcquire()).toBe(true)
    expect(l.tryAcquire()).toBe(true)
    expect(l.tryAcquire()).toBe(true)
  })

  it('fails when tokens are exhausted', () => {
    const l = fastLimiter(2) // burst = 2
    l.tryAcquire()
    l.tryAcquire()
    expect(l.tryAcquire()).toBe(false)
  })

  it('always returns true when disabled', () => {
    const l = new RateLimiter({ enabled: false, rpsLimit: 0, envPrefix: null })
    for (let i = 0; i < 100; i++) {
      expect(l.tryAcquire()).toBe(true)
    }
  })

  it('consumes one token per call', () => {
    const l = fastLimiter(5)
    l.tryAcquire()
    l.tryAcquire()
    const { tokens } = l.getStatus()
    // tokens should be between 2.9 and 3.1 (tiny real time may have elapsed)
    expect(tokens).toBeGreaterThanOrEqual(2.9)
    expect(tokens).toBeLessThanOrEqual(3.1)
  })
})

describe('RateLimiter — acquire (blocking)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('resolves immediately when tokens are available', async () => {
    const l = fastLimiter(10)
    await expect(l.acquire()).resolves.toBeUndefined()
  })

  it('waits when tokens are exhausted', async () => {
    const l = fastLimiter(1) // 1 RPS — 1 token, refills 1/s
    await l.acquire() // drain the token

    const pending = l.acquire()
    // Should not resolve immediately
    let resolved = false
    pending.then(() => { resolved = true })
    await Promise.resolve() // flush microtasks
    expect(resolved).toBe(false)

    // Advance time by 1 second → token refills
    await vi.advanceTimersByTimeAsync(1000)
    await pending
    expect(resolved).toBe(true)
  })

  it('resolves immediately when disabled', async () => {
    const l = new RateLimiter({ enabled: false, envPrefix: null })
    // Even with zero tokens, acquire resolves
    await expect(l.acquire()).resolves.toBeUndefined()
    await expect(l.acquire()).resolves.toBeUndefined()
  })
})

describe('RateLimiter — token refill', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('refills tokens over time', async () => {
    const l = fastLimiter(10) // 10 RPS, burst = 10
    // Drain all 10 tokens
    for (let i = 0; i < 10; i++) l.tryAcquire()
    expect(l.getStatus().tokens).toBeLessThan(0.1)

    // Advance 500ms → should refill ~5 tokens
    await vi.advanceTimersByTimeAsync(500)
    const { tokens } = l.getStatus()
    expect(tokens).toBeGreaterThanOrEqual(4.9)
    expect(tokens).toBeLessThanOrEqual(5.1)
  })

  it('does not exceed burst capacity', async () => {
    const l = new RateLimiter({ rpsLimit: 100, burst: 5, envPrefix: null })
    await vi.advanceTimersByTimeAsync(10_000) // wait a long time
    expect(l.getStatus().tokens).toBe(5) // capped at burst
  })
})

describe('RateLimiter — getStatus', () => {
  it('reflects current token count', () => {
    const l = fastLimiter(4)
    l.tryAcquire()
    const { tokens, rpsLimit, burst, enabled } = l.getStatus()
    expect(tokens).toBeGreaterThanOrEqual(2.9) // ~3 remaining
    expect(rpsLimit).toBe(4)
    expect(burst).toBe(4)
    expect(enabled).toBe(true)
  })
})

// ─── rateLimitFetch ───────────────────────────────────────────────────────────

describe('rateLimitFetch', () => {
  it('calls limiter.acquire() before each request', async () => {
    const limiter = fastLimiter(100)
    const acquireSpy = vi.spyOn(limiter, 'acquire')
    const mockFetch = vi.fn().mockResolvedValue(new Response('ok'))

    const fetch = rateLimitFetch(mockFetch as unknown as typeof globalThis.fetch, limiter)
    await fetch('https://example.com')

    expect(acquireSpy).toHaveBeenCalledOnce()
    expect(mockFetch).toHaveBeenCalledWith('https://example.com')
  })

  it('passes all fetch arguments through', async () => {
    const limiter = fastLimiter(100)
    const mockFetch = vi.fn().mockResolvedValue(new Response('ok'))
    const fetch = rateLimitFetch(mockFetch as unknown as typeof globalThis.fetch, limiter)

    const opts = { method: 'POST', body: 'data' }
    await fetch('https://example.com', opts)
    expect(mockFetch).toHaveBeenCalledWith('https://example.com', opts)
  })

  it('returns the fetch response', async () => {
    const limiter = fastLimiter(100)
    const expected = new Response('hello')
    const mockFetch = vi.fn().mockResolvedValue(expected)
    const fetch = rateLimitFetch(mockFetch as unknown as typeof globalThis.fetch, limiter)

    const res = await fetch('https://example.com')
    expect(res).toBe(expected)
  })
})

// ─── getGlobalLimiter / resetGlobalLimiter ────────────────────────────────────

describe('getGlobalLimiter', () => {
  beforeEach(() => resetGlobalLimiter())

  it('returns the same instance on repeated calls', () => {
    const a = getGlobalLimiter({ envPrefix: null })
    const b = getGlobalLimiter({ envPrefix: null })
    expect(a).toBe(b)
  })

  it('options only apply on first call', () => {
    getGlobalLimiter({ rpsLimit: 5, envPrefix: null })
    const second = getGlobalLimiter({ rpsLimit: 99, envPrefix: null }) // ignored
    expect(second.getStatus().rpsLimit).toBe(5)
  })

  it('resetGlobalLimiter clears the singleton', () => {
    const first = getGlobalLimiter({ envPrefix: null })
    resetGlobalLimiter()
    const second = getGlobalLimiter({ envPrefix: null })
    expect(first).not.toBe(second)
  })
})
