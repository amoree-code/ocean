// A sliding-window limiter: at most `max` hits per `windowMs` for each key.
export function createRateLimiter(
  max: number,
  windowMs: number,
  now: () => number = Date.now,
): (key: string) => boolean {
  const hits = new Map<string, number[]>();
  return (key) => {
    const at = now();
    const recent = (hits.get(key) ?? []).filter((time) => time > at - windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(at);
    hits.set(key, recent);
    return true;
  };
}
