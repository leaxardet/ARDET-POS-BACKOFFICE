import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginRateLimiter } from './rateLimit';

test('LoginRateLimiter blocks after max failed attempts and resets on success or window expiry', () => {
  const limiter = new LoginRateLimiter(3, 60_000);
  const key = '127.0.0.1:owner.gavii';

  assert.equal(limiter.check(key, 1000).allowed, true);
  limiter.recordFailure(key, 1000);
  limiter.recordFailure(key, 2000);
  assert.equal(limiter.check(key, 3000).allowed, true);

  limiter.recordFailure(key, 3000);
  const blocked = limiter.check(key, 4000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);

  // Window expiry clears block
  assert.equal(limiter.check(key, 62_000).allowed, true);

  // Explicit reset clears block immediately
  limiter.recordFailure(key, 70_000);
  limiter.recordFailure(key, 70_100);
  limiter.recordFailure(key, 70_200);
  assert.equal(limiter.check(key, 70_300).allowed, false);
  limiter.reset(key);
  assert.equal(limiter.check(key, 70_300).allowed, true);
});
