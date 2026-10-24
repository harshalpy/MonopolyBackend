export interface TokenBucket {
    rate: number;
    burst: number;
    tokens: number;
    at: number;
}

export function createBucket(
    limits: {
        rate: number;
        burst: number;
    },
    now: number
): TokenBucket {
    return { ...limits, tokens: limits.burst, at: now };
}

export function take(bucket: TokenBucket, now: number): boolean {
    const refilled = bucket.tokens + (Math.max(0, now - bucket.at) / 1000) * bucket.rate;
    bucket.tokens = Math.min(bucket.burst, refilled);
    bucket.at = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
}
