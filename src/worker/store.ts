export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/** Methods that read or expire rows take `now` (ms since epoch) so tests control the clock. A row is live while expires_at > now. */
/** The `stats` counter row (migrations 0002 and 0003) is missing, so the cap cannot be checked. Creates fail closed with this. */
export class CounterMissingError extends Error {
  constructor() {
    super("The stats counter row is missing. Repair: INSERT INTO stats (id, stored, bytes) SELECT 1, COUNT(*), COALESCE(SUM(length(blob)), 0) FROM secrets");
    this.name = "CounterMissingError";
  }
}

export interface SecretStore {
  /** One atomic step: insert only if fewer than `maxStored` rows are stored and the bytes of all stored blobs after this insert stay at or below `maxBytes`. False = refused. Throws CounterMissingError if the counter row is missing (never fails open, never reports that as full). Counts stored rows and bytes, expired ones not yet purged included (the router purges first), from the `stats` counter row that triggers keep exact. Must never overshoot under concurrency. */
  insertIfBelowCap(id: string, blob: Uint8Array<ArrayBuffer>, expiresAt: number, maxStored: number, maxBytes: number): Promise<boolean>;
  /**
   * The PUT path (short secrets, client-chosen id; migration 0004), one atomic statement: insert with `client_id = 1` only if the
   * id is neither stored (live or expired and not yet purged) nor remembered in `burnt` (until > now), fewer than `maxStored`
   * rows are stored and the bytes stay at or below `maxBytes`. "taken" = the id is used or remembered, "full" = a cap refused.
   * Throws CounterMissingError like insertIfBelowCap. The classification of a refusal is a second read and not atomic with
   * the insert: a race can mislabel a refusal, never store twice or overshoot a cap.
   */
  insertNewIfBelowCap(id: string, blob: Uint8Array<ArrayBuffer>, expiresAt: number, now: number, maxStored: number, maxBytes: number): Promise<"stored" | "full" | "taken">;
  /** One atomic step: delete the live row and return its blob; null if missing or expired. Exactly one concurrent caller wins. */
  take(id: string, now: number): Promise<Uint8Array<ArrayBuffer> | null>;
  /** True if a live row exists. Never deletes or modifies it. */
  exists(id: string, now: number): Promise<boolean>;
  /** Delete rows with expires_at <= now, and spent tombstones (until <= now). Frees space only; reads already enforce expiry. */
  purgeExpired(now: number): Promise<void>;
}
