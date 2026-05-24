/**
 * @caseyzandbergen/rate-limiter
 *
 * Token bucket rate limiter. Zero dependencies.
 * Works with any HTTP client via the rateLimitFetch() wrapper.
 *
 * @example Basic usage
 * ```ts
 * import { RateLimiter, rateLimitFetch } from '@caseyzandbergen/rate-limiter'
 *
 * const limiter = new RateLimiter({ rpsLimit: 10 })
 * const fetch = rateLimitFetch(globalThis.fetch, limiter)
 * const res = await fetch('https://api.example.com/data')
 * ```
 *
 * @example Env var config (envPrefix = 'MY_APP')
 * ```
 * MY_APP_RPS=5
 * MY_APP_BURST=10
 * MY_APP_ENABLED=true
 * MY_APP_LOG=false
 * ```
 */

export interface RateLimiterOptions {
  /** Requests per second. Default: 10 (or ${envPrefix}_RPS env var). */
  rpsLimit?: number
  /** Burst capacity in tokens. Default: rpsLimit (or ${envPrefix}_BURST env var). */
  burst?: number
  /** Enable or disable rate limiting. Default: true (or ${envPrefix}_ENABLED env var). */
  enabled?: boolean
  /**
   * Prefix for environment variable config.
   * e.g. 'MY_APP' reads MY_APP_RPS, MY_APP_BURST, MY_APP_ENABLED, MY_APP_LOG.
   * Default: 'RATE_LIMIT'. Set to null to skip env var loading entirely.
   */
  envPrefix?: string | null
  /** Log rate limit events to console. Default: false (or ${envPrefix}_LOG env var). */
  log?: boolean
}

export class RateLimiter {
  private tokens: number
  private lastRefill: number
  private readonly rpsLimit: number
  private readonly burst: number
  private readonly enabled: boolean
  private readonly log: boolean

  constructor(options: RateLimiterOptions = {}) {
    const prefix = options.envPrefix !== undefined ? options.envPrefix : 'RATE_LIMIT'
    const env = (key: string): string | undefined =>
      prefix != null ? process.env[`${prefix}_${key}`] : undefined

    const rpsLimit = options.rpsLimit ?? parseFloat(env('RPS') ?? '10')
    const burst = options.burst ?? (parseInt(env('BURST') ?? '', 10) || rpsLimit)
    const enabled = options.enabled ?? env('ENABLED') !== 'false'
    const log = options.log ?? env('LOG') === 'true'

    this.rpsLimit = rpsLimit
    this.burst = burst
    this.enabled = enabled
    this.log = log
    this.tokens = burst
    this.lastRefill = Date.now()

    if (this.log && this.enabled) {
      console.log(`[rate-limiter] enabled: ${this.rpsLimit} RPS, burst: ${this.burst}`)
    }
  }

  private refillBucket(): void {
    const now = Date.now()
    const elapsed = (now - this.lastRefill) / 1000 // seconds
    const added = elapsed * this.rpsLimit
    this.tokens = Math.min(this.burst, this.tokens + added)
    this.lastRefill = now
  }

  /**
   * Block until a token is available, then consume it.
   * If rate limiting is disabled, returns immediately.
   */
  async acquire(): Promise<void> {
    if (!this.enabled) return

    this.refillBucket()
    if (this.tokens >= 1) {
      this.tokens -= 1
      if (this.log) {
        console.log(`[rate-limiter] acquired, tokens left: ${Math.floor(this.tokens)}`)
      }
      return
    }

    // Wait for enough tokens to refill
    const tokensNeeded = 1 - this.tokens
    const waitMs = (tokensNeeded / this.rpsLimit) * 1000
    if (this.log) {
      console.log(`[rate-limiter] waiting ${waitMs.toFixed(0)}ms for token`)
    }
    await new Promise(resolve => setTimeout(resolve, waitMs))
    this.refillBucket()
    this.tokens -= 1
  }

  /**
   * Non-blocking: consume a token if available, return false if not.
   */
  tryAcquire(): boolean {
    if (!this.enabled) return true
    this.refillBucket()
    if (this.tokens >= 1) {
      this.tokens -= 1
      return true
    }
    return false
  }

  /** Current limiter state (for debugging). */
  getStatus(): { tokens: number; rpsLimit: number; burst: number; enabled: boolean } {
    this.refillBucket()
    return {
      tokens: this.tokens,
      rpsLimit: this.rpsLimit,
      burst: this.burst,
      enabled: this.enabled,
    }
  }
}

/**
 * Wrap a fetch function to apply rate limiting before every request.
 *
 * @example
 * ```ts
 * const limiter = new RateLimiter({ rpsLimit: 5 })
 * const fetch = rateLimitFetch(globalThis.fetch, limiter)
 * await fetch('https://api.example.com')  // throttled automatically
 * ```
 */
export function rateLimitFetch(
  fetchFn: typeof globalThis.fetch,
  limiter: RateLimiter
): typeof globalThis.fetch {
  return async (...args: Parameters<typeof globalThis.fetch>): Promise<Response> => {
    await limiter.acquire()
    return fetchFn(...args)
  }
}

/** Singleton: shared limiter instance for cases where one limiter serves the whole process. */
let _global: RateLimiter | null = null

export function getGlobalLimiter(options?: RateLimiterOptions): RateLimiter {
  if (!_global) _global = new RateLimiter(options)
  return _global
}

/** Reset the singleton (useful in tests). */
export function resetGlobalLimiter(): void {
  _global = null
}
