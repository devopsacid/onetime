import { SHORT_MAX_TTL_SECONDS } from "../shared/limits";
import type { ClientKind } from "../shared/usage";
import { ApiError } from "./api";
import type { DerivedCode } from "./short-code";

/** The expiry options a short link may use (docs/plans/short-links.md, decision 6). DOM-free. */
export function shortTtlValues(values: readonly number[]): number[] {
  return values.filter((value) => value <= SHORT_MAX_TTL_SECONDS);
}

export interface CreateShortDeps {
  generateCode(): string;
  derive(code: string): Promise<DerivedCode>;
  encrypt(text: string, passphrase: string | undefined, linkKey: string): Promise<{ blob: Uint8Array<ArrayBuffer>; passphrase: boolean }>;
  put(id: string, blob: Uint8Array<ArrayBuffer>, ttlSeconds: number, kind: ClientKind): Promise<void>;
}

/**
 * Makes a short secret: draw a code, derive its id and key (slow), encrypt with that key, store under the id. A taken id (412)
 * gets one new code; a second 412 or any other server answer is thrown to the caller. The code is returned only after the
 * server stored the blob. A ttl above one day is refused before anything is drawn or sent.
 */
export async function createShort(
  text: string,
  passphrase: string | undefined,
  ttlSeconds: number,
  deps: CreateShortDeps,
): Promise<{ code: string; passphrase: boolean }> {
  if (ttlSeconds > SHORT_MAX_TTL_SECONDS) throw new Error("A short link lasts at most 1 day");
  for (let attempt = 0; ; attempt++) {
    const code = deps.generateCode();
    const derived = await deps.derive(code);
    const made = await deps.encrypt(text, passphrase, derived.key);
    try {
      await deps.put(made.passphrase ? derived.idPassphrase : derived.id, made.blob, ttlSeconds, made.passphrase ? "text-pass" : "text");
      return { code, passphrase: made.passphrase };
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 412) || attempt >= 1) throw error;
    }
  }
}
