# @caseyzandbergen/rate-limiter

Token bucket rate limiter for HTTP clients. Zero dependencies.

## Install

```bash
npm install @caseyzandbergen/rate-limiter
```

## Usage

### Basic

```ts
import { RateLimiter, rateLimitFetch } from '@caseyzandbergen/rate-limiter'

const limiter = new RateLimiter({ rpsLimit: 10 })
const fetch = rateLimitFetch(globalThis.fetch, limiter)

// All requests through this fetch are throttled to 10 RPS
const res = await fetch('https://api.example.com/data')
```

### Singleton

```ts
import { getGlobalLimiter, rateLimitFetch } from '@caseyzandbergen/rate-limiter'

const fetch = rateLimitFetch(globalThis.fetch, getGlobalLimiter({ rpsLimit: 5 }))
```

### Options

```ts
new RateLimiter({
  rpsLimit: 10,    // requests per second (default: 10)
  burst: 20,       // max burst tokens (default: rpsLimit)
  enabled: true,   // set false to disable (useful in tests)
  envPrefix: 'MY_APP', // read config from env vars (default: 'RATE_LIMIT')
  log: false,      // log events to console (default: false)
})
```

### Environment variable config

Set `envPrefix` once; the rest comes from env vars:

| Option | Env var (prefix = `MY_APP`) | Default |
|--------|-----------------------------|---------|
| `rpsLimit` | `MY_APP_RPS` | `10` |
| `burst` | `MY_APP_BURST` | `rpsLimit` |
| `enabled` | `MY_APP_ENABLED` | `true` |
| `log` | `MY_APP_LOG` | `false` |

```ts
// reads MY_APP_RPS, MY_APP_BURST, MY_APP_ENABLED, MY_APP_LOG
new RateLimiter({ envPrefix: 'MY_APP' })
```

Set `envPrefix: null` to skip env vars entirely and use only the constructor options.

### Non-blocking check

```ts
const limiter = new RateLimiter({ rpsLimit: 5 })

if (limiter.tryAcquire()) {
  // token available — make the request
} else {
  // no token available — skip or queue
}
```

### Debug status

```ts
const { tokens, rpsLimit, burst, enabled } = limiter.getStatus()
console.log(`${tokens.toFixed(1)} / ${burst} tokens available`)
```

## API

### `new RateLimiter(options?)`

| Option | Type | Default |
|--------|------|---------|
| `rpsLimit` | `number` | `10` |
| `burst` | `number` | `rpsLimit` |
| `enabled` | `boolean` | `true` |
| `envPrefix` | `string \| null` | `'RATE_LIMIT'` |
| `log` | `boolean` | `false` |

### `limiter.acquire(): Promise<void>`

Blocks until a token is available, then consumes it. If disabled, returns immediately.

### `limiter.tryAcquire(): boolean`

Non-blocking. Returns `true` if a token was consumed, `false` if none available.

### `limiter.getStatus()`

Returns `{ tokens, rpsLimit, burst, enabled }` for debugging.

### `rateLimitFetch(fetchFn, limiter)`

Wraps any fetch-compatible function. Calls `limiter.acquire()` before each request.

### `getGlobalLimiter(options?)`

Returns a shared singleton instance. Options only apply on first call.

### `resetGlobalLimiter()`

Clears the singleton — intended for use in tests.

## How it works

Token bucket algorithm: a bucket starts full at `burst` tokens. Each request consumes one token. Tokens refill at `rpsLimit` per second. When the bucket is empty, `acquire()` waits for the next token.

## License

MIT
