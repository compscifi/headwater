/**
 * Hard caps on paid calls per receipt. At list prices the defaults come to about $0.10 per receipt in the
 * worst case: every X page full and every Data Universe answer at its limit.
 */
export interface BudgetCaps {
  "desearch.x_search": number;
  "desearch.web": number;
  "desearch.web_index": number;
  "desearch.urls": number;
  "desearch.user_posts": number;
  "desearch.reddit_post": number;
  "data_universe.on_demand": number;
  "chutes.chat": number;
  "its_ai.text": number;
}

export type BudgetKey = keyof BudgetCaps;

export const DEFAULT_BUDGET: BudgetCaps = {
  "desearch.x_search": 16,
  "desearch.web": 2,
  "desearch.web_index": 1,
  "desearch.urls": 2,
  "desearch.user_posts": 3,
  "desearch.reddit_post": 1,
  "data_universe.on_demand": 5,
  "chutes.chat": 2,
  "its_ai.text": 2,
};

export class CallBudget {
  private readonly caps: BudgetCaps;
  private readonly counts = new Map<BudgetKey, number>();

  constructor(caps: Partial<BudgetCaps> = {}) {
    this.caps = { ...DEFAULT_BUDGET, ...caps };
  }

  /** Reserves one call. Returns false when the cap is spent; the caller must not make the call. */
  take(key: BudgetKey): boolean {
    const used = this.counts.get(key) ?? 0;
    if (used >= this.caps[key]) return false;
    this.counts.set(key, used + 1);
    return true;
  }

  remaining(key: BudgetKey): number {
    return this.caps[key] - (this.counts.get(key) ?? 0);
  }

  usage(): Record<string, { used: number; cap: number }> {
    const out: Record<string, { used: number; cap: number }> = {};
    for (const key of Object.keys(this.caps) as BudgetKey[]) {
      out[key] = { used: this.counts.get(key) ?? 0, cap: this.caps[key] };
    }
    return out;
  }
}
