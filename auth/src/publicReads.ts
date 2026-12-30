import { createHmac, randomBytes } from "node:crypto";
import { visitorOf } from "./caller.js";

/**
 * Local gateway boundary: how many public reads one visitor (`visitorOf`) may make a minute. Only short-lived salted
 * digests are held in memory; no client IP or request log is written to application storage. Production edge/provider
 * selection must enforce the same budget across replicas.
 *
 * At most `maxCallers` visitors are counted at once. When that many are, a new one takes the place of the visitor with
 * the fewest reads and starts from that visitor's count (the Space-Saving algorithm). So a count is never below the
 * reads its visitor was allowed, and above them by at most the minute's allowed reads divided by `maxCallers`. A new
 * visitor is refused only once every place is held by a visitor at the limit.
 */
export class PublicReadLimiter {
  private window = -1;
  private salt = randomBytes(32);
  private counts = new Map<string, number>();
  /** The same visitors by count, and a floor for the lowest count once every place is taken: counts only rise. */
  private byCount = new Map<number, Set<string>>();
  private lowest = 1;

  constructor(
    private limit = 120,
    private maxCallers = 10_000
  ) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(maxCallers) ||
      maxCallers < 1
    )
      throw new Error("Invalid public read budget");
  }

  take(clientIp: string, now = Date.now()): boolean {
    const window = Math.floor(now / 60_000);
    if (window !== this.window) {
      this.window = window;
      this.salt = randomBytes(32);
      this.counts.clear();
      this.byCount.clear();
      this.lowest = 1;
    }
    const key = createHmac("sha256", this.salt)
      .update(visitorOf(clientIp))
      .digest("hex");
    const counted = this.counts.get(key);
    const full = this.counts.size >= this.maxCallers;
    const used = counted ?? (full ? this.lowestCount() : 0);
    if (used >= this.limit) return false;
    if (counted !== undefined) this.remove(key, counted);
    else if (full) {
      const [replaced] = this.byCount.get(used)!;
      this.remove(replaced, used);
    }
    this.add(key, used + 1);
    return true;
  }

  retryAfter(now = Date.now()): number {
    return Math.max(
      1,
      Math.ceil(((Math.floor(now / 60_000) + 1) * 60_000 - now) / 1000)
    );
  }

  private lowestCount(): number {
    while (!this.byCount.has(this.lowest)) this.lowest++;
    return this.lowest;
  }

  private add(key: string, count: number): void {
    this.counts.set(key, count);
    const visitors = this.byCount.get(count);
    if (visitors) visitors.add(key);
    else this.byCount.set(count, new Set([key]));
  }

  private remove(key: string, count: number): void {
    this.counts.delete(key);
    const visitors = this.byCount.get(count)!;
    visitors.delete(key);
    if (!visitors.size) this.byCount.delete(count);
  }
}
