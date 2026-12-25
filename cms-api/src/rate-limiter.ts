import { DurableObject } from "cloudflare:workers";

export interface ConsumeRequest {
  capacity: number;
  refillPerSecond: number;
  cost?: number;
  nowMs?: number;
}

export interface ConsumeResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** The last answer of the donationHealth function and the time left before it ends. */
export interface DonationHealth {
  status: string | null;
  validMs: number;
}

const DONATION_HEALTH_KEY = "donation-health";
const DONATION_HEALTH_FAILURE_MS = 5_000;

interface BucketRow {
  [key: string]: SqlStorageValue;
  tokens: number;
  updated_at: number;
}

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export class CmsRateLimiter extends DurableObject<Env> {
  #donationHealthRead?: Promise<DonationHealth>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS token_bucket (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        tokens REAL NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  }

  async consume(input: ConsumeRequest): Promise<ConsumeResult> {
    const { capacity, refillPerSecond } = input;
    if (!finitePositive(capacity) || !finitePositive(refillPerSecond)) {
      throw new TypeError("Rate limit values must be positive finite numbers");
    }
    const cost = input.cost ?? 1;
    if (!Number.isSafeInteger(cost) || cost < 1 || cost > capacity) {
      throw new TypeError("Rate limit cost must be a whole number within capacity");
    }

    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new TypeError("Rate limit time must be a nonnegative integer");
    }

    const stored = [
      ...this.ctx.storage.sql.exec<BucketRow>("SELECT tokens, updated_at FROM token_bucket WHERE singleton = 1"),
    ][0];
    const elapsedMs = stored ? Math.max(0, nowMs - stored.updated_at) : 0;
    const available = stored ? Math.min(capacity, stored.tokens + (elapsedMs / 1_000) * refillPerSecond) : capacity;
    const allowed = available >= cost;
    const remainingTokens = allowed ? available - cost : available;
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((cost - available) / refillPerSecond));

    this.ctx.storage.sql.exec(
      `INSERT INTO token_bucket (singleton, tokens, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         tokens = excluded.tokens,
         updated_at = excluded.updated_at`,
      remainingTokens,
      nowMs,
    );

    return {
      allowed,
      remaining: Math.max(0, Math.floor(remainingTokens)),
      retryAfterSeconds,
    };
  }

  /** One named object asks for the whole site, and only when a page request needs a new answer. */
  async donationHealth(): Promise<DonationHealth> {
    const held = this.ctx.storage.kv.get<{ status: string | null; validUntil: number }>(DONATION_HEALTH_KEY);
    const validMs = held ? held.validUntil - Date.now() : 0;
    if (held && validMs > 0) return { status: held.status, validMs };
    this.#donationHealthRead ??= this.#readDonationHealth().finally(() => {
      this.#donationHealthRead = undefined;
    });
    return this.#donationHealthRead;
  }

  async #readDonationHealth(): Promise<DonationHealth> {
    let health: DonationHealth = { status: null, validMs: DONATION_HEALTH_FAILURE_MS };
    try {
      const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/donationHealth`, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(2_000),
      });
      const answer = response.ok ? await response.json<Partial<DonationHealth>>() : undefined;
      if (typeof answer?.status === "string") {
        health = { status: answer.status, validMs: Number(answer.validMs) || DONATION_HEALTH_FAILURE_MS };
      }
    } catch {
      // An unavailable health service supplies no observation of the PBS form.
    }
    this.ctx.storage.kv.put(DONATION_HEALTH_KEY, { status: health.status, validUntil: Date.now() + health.validMs });
    return health;
  }
}
