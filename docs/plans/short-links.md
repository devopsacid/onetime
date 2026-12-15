# ADR: short links that can be written by hand or said aloud

Status: proposed 2026-12-15 (architect). Fixed owner decisions of 2026-12-15: a 12-character code (60 bits) shown as `xxxx-xxxx-xxxx`, Crockford-style alphabet; opt-in, text only, long link stays the default, files keep long links; the owner accepts that a short link is weaker than the 256-bit link and wants the texts to say so. Additions of the same day: the code may also be written as words, and a section on saying a link aloud (including a "live mode" feasibility note). Not implemented. Branch `feat/short-links`, worktree `/home/claude/onetime-short-links`.

## Recommendation

- **One code, two spellings.** A short secret is named by a 60-bit random code `C`. Spelling 1: 12 characters, `k7mq-x2fp-9dtw`. Spelling 2: 6 words from a fixed 2,048-word list (BIP39 English, MIT, with 24 substituted slots: 4 homophones, `win`, `satoshi` and 18 words that read badly; see Deviations), e.g. `okay-episode-pen-uncle-resemble-total`, which carries the same 60 bits plus a 6-bit check. Readers accept either spelling wherever a code is accepted.
- **Everything comes from the whole code through a slow KDF.** `S = PBKDF2-SHA-256(C, "onetime short v1", 600,000)`; then HKDF gives the server id (128 bits, today's `ID_PATTERN`) and the 32-byte link key. The key feeds the **unchanged blob v2 codec**. No new blob format. The KDF runs only in the browser and the CLI.
- **The passphrase option is bound into the id**: a passphrase secret is stored under a different id (`HKDF info "… id passphrase"`). A reader that does not know which variant it has derives both ids and asks `GET /api/secrets/<id>` for each (status never burns), so a code without the passphrase hint can never burn a passphrase secret. One link prefix: `#s.`.
- **New create route** `PUT /api/secrets/<id>?ttl=&kind=` with `If-None-Match: *`: client-chosen id, text-sized blobs only, TTL at most 1 day, one atomic capped insert, 412 if the id is taken. Old routers answer 405, so nothing is stored by accident.
- **Tombstones** (migration `0004_short.sql`): when a short secret is deleted (revealed or purged), its id is remembered (no data) until 7 days after its expiry, so whoever intercepted a code cannot store a substitute secret under the same code. Without this, short links would lose the property "if someone else opened it first, you see that it is gone".
- **No check character** in the 12-character spelling (it would come out of the fixed 60 bits). A mistyped character derives an unrelated id: the page says "No secret matches this code"; nothing is burned. The word spelling has 6 spare bits, used as a check, so most word typos are caught locally before any request.
- **Usage counters stay inside `text`/`text-pass`.** No new label, no counter text changes.
- **Live mode** (PAKE + shared clipboard): **later**, as a separate ADR, after a rate limit exists. Not part of this feature.

## Context (facts this plan relies on)

- Today the server makes the id (`newId`, 16 random bytes, `src/worker/index.ts`), the client makes a random 32-byte key (`encryptSecret`, `src/web/crypto.ts`) and the link is `#2.<id>.<key>` (`buildLink`, `src/web/link.ts`).
- `parseFragment` splits on `.`: two segments must be `ID_PATTERN` (22 base64url chars) and `KEY_PATTERN` (43); three segments need `FORMAT_PATTERN` first; anything else is `"invalid"`. The CLI's `parseLinkInput` (`cli/core.ts`) uses `parseFragment`; for text without `://` it treats the whole text as a fragment.
- The page asks `GET /api/secrets/<id>` (`secretExists`) before it offers Reveal (`route()` in `src/web/main.ts`); only `POST …/reveal` burns.
- The router matches `/api/secrets/<id>` for status: any method other than GET there is answered `405 Allow: GET` (`handle`, `src/worker/index.ts`). So a PUT to an old router stores nothing.
- Stores (`src/worker/store-d1.ts`, `server/store-sqlite.ts`) run one capped `INSERT … SELECT … WHERE (SELECT stored < ?4 AND bytes + length(?2) <= ?5 FROM stats WHERE id = 1)` and one `DELETE … RETURNING blob`; `expectAtomicSql` in `test/contract/api-contract.ts` checks both structurally.
- workerd refuses high PBKDF2 counts; tests use the `pbkdf2Iterations` hook (`createCodec`, `Io.pbkdf2Iterations`); the independent `node:crypto` test proves the real format (`docs/plans/blob-v2.md`).
- No per-IP rate limit; global cap 20,000 stored rows; D1 free plan: 5 million rows read and 100,000 rows written per day; D1 Time Travel keeps 7 days of history (CLAUDE.md "Known open points").
- The self-host server counts concurrent uploads only for `POST /api/secrets` (`isUpload`, `server/http.ts`).
- GPU speed used below: hashcat 6.2.6 benchmark of an RTX 4090, mode 10900 (PBKDF2-HMAC-SHA256, 999 iterations): 8,865.7 kH/s (public benchmark gist by Chick3nman, read 2026-12-15). That is about 8.86 × 10^9 iterations/s, so **about 14,800 codes per second per GPU at 600,000 iterations**. An order-of-magnitude figure; newer GPUs are faster by small factors.
- Word lists measured on 2026-12-15 (downloaded copies, not vendored): BIP39 English: 2,048 words, 3 to 8 letters, average 5.4, all first-4-letter prefixes unique, `License: MIT` in the BIP-0039 header, SHA-256 of `english.txt` `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`. EFF large: 7,776 words, average 7.0, only 3,748 distinct 4-letter prefixes. EFF short list 1: 1,296 words, average 4.5, 1,218 distinct 4-letter prefixes. EFF short list 2: unique 3-letter prefixes but average 7.3 letters. All EFF lists are CC BY 3.0 US. BIP39 English contains both members of four homophone pairs: right/write, pair/pear, piece/peace, wear/where.

## Decisions

### 1. The code

- Alphabet (value 0 to 31): `0123456789abcdefghjkmnpqrstvwxyz` (Crockford base32 without `i l o u`). Written in lowercase, as in the owner's example.
- `C` = 12 symbols, the first the most significant; a 60-bit integer. **Code bytes** = `C` as an unsigned 64-bit big-endian integer (8 bytes, top 4 bits zero).
- Generation: 12 bytes from `crypto.getRandomValues`, each `& 31` (256 is a multiple of 32, so no bias). Exactly 60 bits of entropy.
- Display: `xxxx-xxxx-xxxx`. Canonical form for links: the same, lowercase with hyphens.
- Reading the character spelling (`normalizeCode`): `NFKC`, lowercase, drop `-`, `_`, spaces (any Unicode whitespace) and `%20`; map `o → 0`, `i → 1`, `l → 1`; then exactly 12 symbols of the alphabet, else invalid. `u` is invalid (as in Crockford). The page reports "A code has 12 characters" or "This code has a character that cannot be in a code" before anything else happens.
- **No check character**: decided. Any check comes out of the fixed 60 bits (a 5-bit check would cut the offline cost by 32). A typo already fails safely: it derives an unrelated id, which does not exist (chance of hitting another live short secret: N / 2^60, at most 1.7 × 10^-14). The cost of no check is a slower failure (one KDF, about a second) and a message that cannot tell "typo" from "already opened"; the texts say both.

### 2. The word spelling (same bits)

- **Decision: 6 words from a 2,048-word list.** 6 × 11 = 66 bits = the 60 code bits followed by a 6-bit check. Index `i` (0 to 5) = bits `65 − 11i … 55 − 11i` of `W = (C << 6) | check`.
- `check` = the top 6 bits of `SHA-256("onetime short v1 check" ‖ code bytes)` (ASCII label, no separator).
- Why not the alternatives:
  - 5 words of a 4,096-word list (12 bits each): no suitable list exists. The best source, EFF large, has only 3,748 distinct 4-letter prefixes (3,119 among words of 7 letters or fewer); even the union of EFF large, EFF short 1 and BIP39 gives only 4,469 distinct 4-letter prefixes and 3,924 among words up to 7 letters. A 4,096 list would need long, rare words and no prefix completion, which is worse for writing and speaking than one more short word.
  - 6 words of 1,024 from EFF short list 1 (average 4.5 letters): feasible (1,218 distinct 4-letter prefixes) and slightly shorter words, but no spare bits, so no check: a wrong but valid word costs a KDF and a "no secret matches" answer. It also means building and freezing our own subset of a CC BY list.
  - 8 words of the PGP word list (8 bits each): phonetically excellent, but 8 words, two alternating lists, and its licence is not clear. Rejected.
- **The list:** BIP39 English (MIT) with slots replaced (decided 2026-12-15: the four homophones `write`, `pear`, `piece`, `wear`, then `win`, `satoshi` and 18 words that read badly next to a secret; the exact table and the hash are in Deviations). Replacements keep their slot (the list is not re-sorted), are common neutral words of 3 to 7 letters, keep every 4-letter prefix unique, are not homophones or one-letter variants of a list word and read neither negative nor violent nor crypto-specific. `tools/build-wordlist.mjs` checks this; the owner approves the final list before deploy. Once shipped, **the list is part of the format forever**: a test pins its SHA-256; any change means format `s2`.
- **Homophone aliases** (reading only, not part of the format, may grow later): spellings that are not list words map to the list word that sounds the same (BIP39 has 83 such pairs with one member in the list, e.g. `won → one`, and after the substitutions `write → right`, `pear → pair`, `piece → peace`, `wear → where`). Rule: an alias is never itself a list word, never a 4-letter prefix of one, and each maps to one word (test-enforced).
- Reading the word spelling (`parseWords`): `NFKC`, lowercase; tokens split on runs of `-`, `_`, `.`, `,`, whitespace or `%20`; exactly 6 tokens. Each token: exact list word; else alias; else, if 4 letters or more, the list word with the same first 4 letters (BIP39 property; this accepts `reseble`, `resem`, and also a wrong tail, which the check catches with 63/64 probability); else **"word N is not in the list"**, reported locally before any KDF or request. Then the check bits must match: else "These words do not fit together. Check them for typos." (local, nothing sent).
- Which spelling: after normalisation, 12 alphabet symbols = character spelling; 6 tokens = word spelling (6 words have at least 18 letters, so the two shapes never overlap); anything else is invalid.
- Bundle size: the list is 13,116 bytes as text, about 13.1 KB as a TS module (6.3 KB gzip, 5.0 KB brotli, measured). Web: a **separate lazily loaded chunk** (`import()` of `src/web/wordlist.ts`), loaded when the short-link option is ticked, the "Have a code?" field is used, or a `#s.` link is opened. Vite emits it under `/assets/` (same origin, `immutable`), so the strict CSP (`script-src 'self'`) stays unchanged. The CLI bundle includes it statically (+13 KB on `dist/cli/onetime.mjs`). The BIP39 MIT notice goes into `wordlist.ts`'s header and the CLI banner next to the existing MIT line.

### 3. Key derivation (WebCrypto; browsers, Node 22+, workerd with the iteration hook)

All labels are ASCII; HKDF is SHA-256 with an empty salt (as `hkdfParams` in `crypto.ts`).

```
S      = PBKDF2-HMAC-SHA-256(password = code bytes (8), salt = "onetime short v1" (16 bytes), iterations = 600000, 256 bits)
id     = base64url(HKDF(S, info = "onetime short v1 id",            128 bits))   ; no passphrase
id_p   = base64url(HKDF(S, info = "onetime short v1 id passphrase", 128 bits))   ; passphrase
K_link = HKDF(S, info = "onetime short v1 key", 256 bits)                        ; same for both variants
```

- `K_link` is handed to the existing v2 codec as `LinkKey { key: base64url(K_link), format: 2, passphrase, file: false }`. From there the blob is a normal v2 text blob: `K_aes = HKDF(K_link, "onetime v2 key")`, or with a passphrase the v2 PBKDF2 path (salt from `K_link`). The flags byte and AAD are unchanged.
- The salt is fixed (not per secret, not per origin): the code alone must find the row. Binding the origin was considered and rejected: it would break every short link of a self-hosted instance that changes its host name, and it buys nothing measurable (a table of all 2^60 codes costs about 2.5 million GPU-years, see the threat section).
- 600,000 iterations as in v2 (the "Preparing…" UI exists; about a second on a desktop, several seconds on old phones). Each factor of iterations multiplies both attacker cost and waiting time; see open question 9.
- The server never runs this KDF and never sees `C`, `S` or `K_link`; it sees only `id` or `id_p`.

### 4. Link grammar (`src/web/link.ts`)

```
fragment-short = ("s" / "S") "." SPELLING        ; after percent-decoding
SPELLING       = 12 alphabet symbols with optional separators   ; see 1
               / 6 words with separators                          ; see 2
written form   = "s." xxxx "-" xxxx "-" xxxx      ; writers always emit the character spelling, lowercase
```

- One prefix for both variants (with and without passphrase), because the variant is found by the two status lookups (decision 5). Hand-copied links lose a `p` easily; with the variant in the id that cannot do harm, so the link does not need to carry it.
- No `w.` prefix: the spellings are told apart by shape. Writers put the character spelling in links (shorter). A hand-typed `#s.okay-episode-pen-uncle-resemble-total` works too.
- New export `parseShortFragment(hash): ShortLink | "invalid" | null` (`null` = not a short fragment, so callers fall through to `parseFragment`; `"invalid"` = `s.` prefix with a bad spelling). `ShortLink = { code: string /* canonical xxxx-xxxx-xxxx */; spelling: "chars" | "words" }`. `parseFragment` stays unchanged and keeps returning `"invalid"` for every short form (test).
- **Old readers, checked against the code:** `#s.k7mq-x2fp-9dtw` splits into two segments, `s` fails `ID_PATTERN`, so today's page shows "This link is incomplete" and makes no request; CLI 0.5.0 `get`/`status` with `https://onetimepass.pages.dev/#s.…` gets `"invalid"` and exits 3 with "The link is damaged or incomplete. It should look like https://<host>/#2.<id>.<key>." Without a scheme (`onetimepass.pages.dev/#s.…`) the old CLI treats the text as a fragment, finds four segments and exits 3 the same way. A bare code (`k7mq-x2fp-9dtw`) is one segment: exit 3. Nothing is burned in any case.

### 5. Open flow (shared by page and CLI)

1. Parse and normalise locally. Word errors are reported here.
2. Derive `S`, `id`, `id_p`, `K_link` (slow step, "Looking up the code…").
3. `GET /api/secrets/<id>` and `GET /api/secrets/<id_p>` (in parallel). Exactly one 200: that variant. Both 404: "No secret matches this code. Check it for typos; if it is right, it was already opened or has expired." Both 200: cannot happen except by a 2^-60 collision; treat as an error and reveal nothing. A status error (offline): show the error with a retry; **do not offer Reveal** (the variant is unknown).
4. Passphrase variant: ask for the passphrase (v2 rules), derive `K_aes`.
5. `POST /api/secrets/<id or id_p>/reveal?kind=text|text-pass`, then open with the v2 codec. Failure texts as for v2 links.

Even a reveal of the wrong variant could not burn anything: its id does not exist.

### 6. API contract change (`src/worker/index.ts`, `src/web/api.ts`, README)

`PUT /api/secrets/<id>?ttl=<s>&kind=<kind>`, headers `Content-Type: application/octet-stream` and `If-None-Match: *`, body = the v2 blob.

| Case | Answer |
|---|---|
| `<id>` fails `ID_PATTERN` | 404 (as for status) |
| no `If-None-Match: *` | 428 `{ error }` |
| wrong Content-Type | 415 |
| `ttl` invalid | 400 |
| `ttl` > `SHORT_MAX_TTL_SECONDS` (86,400) | 409 `{ error, maxTtl: 86400 }` (same shape as the near-full answer; clients already handle it) |
| body > `MAX_TEXT_BLOB_BYTES` (16,418) | 413 (text only: client-chosen ids never hold large blobs) |
| body ≤ 28 bytes | 400 |
| id exists (live or expired-not-purged) or is tombstoned | 412 `{ error: "This code is taken" }` |
| full | 503 `Retry-After: 300` (the near-full 409 cannot happen: TTL ≤ 1 day) |
| counter row missing | 500 (`CounterMissingError`, name only) |
| stored | 201 `{ id }` (echoes the id; clients check it equals the one they sent) |

- Purge runs first, like POST. Counted (`create/<kind>`) only on 201. Reveal, status and `burn-id` are unchanged (same id pattern, same table).
- `POST /api/secrets` is unchanged and never touches tombstones.
- **Store method** `insertNewIfBelowCap(id, blob, expiresAt, now, maxStored, maxBytes): Promise<"stored" | "full" | "taken">`, one statement:

  ```sql
  INSERT INTO secrets (id, blob, expires_at, client_id) SELECT ?1, ?2, ?3, 1
   WHERE (SELECT stored < ?4 AND bytes + length(?2) <= ?5 FROM stats WHERE id = 1)
     AND NOT EXISTS (SELECT 1 FROM burnt WHERE id = ?1 AND until > ?6)
  ON CONFLICT (id) DO NOTHING
  ```

  On 0 changes, one classification read (`counter` present? id in `secrets` or live in `burnt`?) maps to `CounterMissingError`, `"taken"` or `"full"`. The read is not atomic with the insert; a race can only mislabel a refusal (taken vs full), never store twice or overshoot the cap. `expectAtomicSql` gains this statement.
- On 412 the client draws a new code and retries once, then reports an error. A 412 is not expected in normal use (probability per create about N / 2^60).
- Self-host: `server/http.ts` counts `PUT /api/secrets/<id>` as an upload too (`isUpload`), so `ONETIME_MAX_UPLOADS` and the bounded drain cover it. Proxy examples pass PUT already (no method filter); the guide says PUT must be allowed.
- Web client: `createShortSecret(id, blob, ttl, kind)` in `api.ts`. CLI: `uploadShort` next to `uploadBlob`; 405 from a server means "This server does not offer short links yet."

### 7. Tombstones (`migrations/0004_short.sql`)

```sql
ALTER TABLE secrets ADD COLUMN client_id INTEGER NOT NULL DEFAULT 0;
CREATE TABLE burnt (id TEXT PRIMARY KEY, until INTEGER NOT NULL);
CREATE INDEX burnt_until ON burnt (until);
CREATE TRIGGER secrets_burnt AFTER DELETE ON secrets WHEN OLD.client_id = 1
BEGIN
  INSERT OR REPLACE INTO burnt (id, until) VALUES (OLD.id, OLD.expires_at + 604800000);
END;
```

- The threat it closes: Mallory reads a code on its way (overheard, photographed note), reveals the secret, then PUTs her own blob under the same id, encrypted with the key she can derive from the same code. The recipient would see a plausible secret and not notice. With a server-chosen id (long links) this is impossible; with a client-chosen id it is possible unless the server refuses re-use. With tombstones Mallory gets 412 and the recipient sees "No secret matches this code".
- The reveal stays one statement (`DELETE … RETURNING blob`); the trigger runs inside it, like the stats triggers of 0002/0003. A short reveal costs one more row write (the tombstone).
- `purgeExpired` also runs `DELETE FROM burnt WHERE until <= ?` (a second statement in the purge, which is not an atomic path).
- Kept: the 128-bit id only, until 7 days after the secret's planned expiry (at most 8 days after creation). No blob, no time of reveal, nothing about the request. The privacy and how-it-works texts say so.
- Growth: each tombstone needs a stored short secret first (cap, D1 write quota). On D1 free, at most about 100,000 writes/day bound it to tens of thousands of rows at a few dozen bytes each. On a self-hosted server without quotas the table grows with the attacker's create+reveal rate for 8 days; the self-hosting guide mentions it next to the other no-rate-limit notes.
- Old code keeps working after the migration (the column has a default, the trigger never fires for its rows), so the migration can go first. The counter repair commands in CLAUDE.md do not change.

### 8. Threat analysis (numbers)

N = number of short secrets whose ids an attacker can test against. R ≈ 14,800 codes/s per RTX 4090-class GPU at 600,000 iterations (Context). A year is 3.16 × 10^7 s.

**Offline, with the database** (Cloudflare, the account holder, a leaked D1-capable token, a legal order, D1 Time Travel restores): the id is a verifier for the code, so every guess is checked against all N ids at once.

| Code | One chosen secret (average) | First of N = 1,000 | First of N = 20,000 | First of N = 100,000 |
|---|---|---|---|---|
| 60 bits (12 chars or 6 words) | 1.24 million GPU-years | 2,475 GPU-years | 124 GPU-years | 25 GPU-years |
| 48 bits (4 words of a 4,096 list) | 302 GPU-years | 0.6 GPU-years | 11 GPU-days | 2.2 GPU-days |
| 44 bits (4 BIP39 words) | 19 GPU-years | 14 GPU-days | 17 GPU-hours | 3.5 GPU-hours |

- Reading: with 60 bits, one specific secret is out of reach; a well-funded attacker with the database and 1,000 GPUs could expect to open **some** short secret among 20,000 in about 45 days. Whoever does that opens a random secret, not a chosen one.
- **Time Travel** keeps blobs and ids of the last 7 days, opened ones included, so N counts all short secrets of the past 7 days plus live ones, not only the 20,000 cap. A secret cracked after it was revealed is still a real secret (a password that may still work).
- The passphrase variant restores protection against this attacker: cracking the code finds `K_link` only; the passphrase still has to be guessed at 600,000 iterations per guess. The texts recommend a passphrase when that matters.
- Long links are unaffected (256-bit key; the id is random and verifies nothing).

**Online, without the database** (no rate limit exists): each code guess costs one KDF and two status requests; a hit has probability N / 2^60 per guess. At the D1 free read quota (5 million rows/day, one row per status lookup, about 2.5 million code guesses per day, after which the whole service fails until 00:00 UTC) for a full week: 1.75 × 10^7 guesses, chance of any hit with N = 20,000 about **3 × 10^-7**, and the KDF work for those guesses is about 1,200 GPU-seconds. Online guessing of 60-bit codes is therefore a denial of service (the existing open point), not a confidentiality risk. With 48 bits the same week gives about 1.2 × 10^-3.

**Maximum TTL 1 day** for short links, enforced by the server on PUT (decision 6). It does not change the offline numbers much (Time Travel dominates), but it cuts the time a code written on paper stays useful from up to 7 days to at most 1 day to whoever finds it, and hand-written use is typically same-day. The page offers 1 hour and 1 day; the CLI refuses `--short` with `--ttl` above 1 day before reading anything.

**Client-chosen ids:** squatting ids is useless without the code; filling the store with PUTs is the same as filling it with POSTs (same caps); PUT on a taken id says "taken", which status already says; large blobs are refused on PUT; a 412 never overwrites. The substitution attack is closed by tombstones (decision 7). Codes are drawn by the client from `getRandomValues`; a sender whose device is compromised loses either way.

**Mistyped codes:** a wrong character derives another id: "No secret matches this code", nothing burned, the real secret stays for the right code. A wrong word is caught locally (unknown word, or check mismatch with probability 63/64); the remaining 1/64 behaves like a wrong character.

**Codes typed into the path** (`onetimepass.pages.dev/s.k7mq…` without `#`): the code then reaches Cloudflare in the request line, where the static 404 page answers (no Function runs; logs are off). Not preventable on the server. Mitigation in the UI: the created view's primary instruction is "Open onetimepass.pages.dev and enter the code", which never puts the code in a URL; the full link is the copy option.

### 9. Web page (`index.html`, `src/web/main.ts`, new DOM-free modules)

- **Create view:** a checkbox under the expiry select, only for text (hidden or disabled while a file is chosen): "Short link (can be written by hand)", with the note "Easier to write down or read aloud, but weaker than the normal link: someone who obtains the stored data could, with a lot of computing power, guess codes. Lasts at most 1 day." Ticking it limits the expiry select to 1 hour and 1 day (7 days disabled, selection moved to 1 day) and loads the word-list chunk. Combines with the passphrase option.
- **Created view (short):**
  - Large code `k7mq-x2fp-9dtw` (monospace, distinct glyphs, `user-select: all`), under it the words `okay · episode · pen · uncle · resemble · total`.
  - Primary instruction: "Open **onetimepass.pages.dev** and enter this code" (self-host: its own host). Then the link `https://onetimepass.pages.dev/#s.k7mq-x2fp-9dtw` with Copy, as for long links.
  - "Read aloud" disclosure: the code in the NATO alphabet, digits as words ("kilo seven mike quebec, x-ray two foxtrot papa, nine delta tango whiskey"), and the words one per line.
  - With a passphrase: the existing "Send the passphrase separately" note.
  - The weakness note again, one sentence, and the "you can check whether it was opened" hint (enter the code without pressing Reveal).
- **"Have a code?"** on the create view of `/` (below the create card): one text field (`autocomplete="off"`, `autocapitalize="none"`, `spellcheck="false"`, `inputmode="text"`) and an Open button. Accepts either spelling, any case, spaces or hyphens, and also a pasted short link. Errors from section 1/2 appear inline before anything is derived or sent. On Open the code is handled **in memory**: it is never written into the address bar or history by the page. Then the open flow of decision 5 with the existing open view.
- Opening `#s.…` from the address bar: same flow; after reveal the fragment is removed (`replaceState`, as today).
- Gone texts for short codes: "No secret matches this code" plus the typo hint (decision 5).
- `pagehide`/`pageshow` clearing (`clearSensitive`) also clears the "Have a code?" field and the shown code, words and phonetic text.
- DOM-free modules (tested in Node/Workers): `src/web/short-code.ts` (`generateCode`, `normalizeCode`, `formatCode`, `codeBytes`, `deriveFromCode(code, { pbkdf2Iterations })`, `parseCodeInput` for either spelling), `src/web/code-words.ts` (`toWords`, `parseWords`, aliases; imports the list), `src/web/wordlist.ts` (the frozen list), `src/web/phonetic.ts` (`spellAloud`). `main.ts` stays wiring.
- `crypto.ts`: `encryptSecret(text, passphrase?, { linkKey })` accepts a given link key (only for short codes; must be a valid `KEY_PATTERN` value). No other codec change.

### 10. CLI (`cli/core.ts`, `cli/main.ts`; version 0.6.0)

- `send --short` and `gen --short`: make a short link; stdout carries only `https://<host>/#s.k7mq-x2fp-9dtw`. `--words` (implies `--short`): stdout carries only `https://<host>/#s.okay-episode-pen-uncle-resemble-total`. The rule "hints on stderr never contain the link or key" holds: the code is the key, so stderr shows neither spelling. Hints add: "Short link: weaker than a normal link, lasts at most 1 day. Enter the code on the site's home page." `--short` with `--file` is a usage error ("Short links are for text only."). `--ttl` above 1 day with `--short` is a usage error before anything is read.
- `get` and `status` accept: a short link with or without `https://` (a text that starts with a DNS host name followed by `/#` is read as `https://<host>/#…`), `#s.…`, `s.…`, a bare code in either spelling (the server comes from `--server`, `ONETIME_SERVER` or the default). Several words given as separate arguments are joined (`get okay episode pen …`) with the existing shell-history note. The hidden prompt becomes "Link or code (input hidden): ".
- Errors: unknown word or failed check: exit 3, "Word N is not in the word list." / "These words do not fit together; check them for typos." with no request made. Both status lookups 404: exit 1 "No secret matches this code. Check it for typos; if it is right, it was already opened or has expired." Passphrase variant: same prompt and `--passphrase-file` rules as v2, decided after the status lookups and before the reveal.
- PUT answered 405 (older server): exit 5 "This server does not offer short links yet."
- `Io.pbkdf2Iterations` covers the code KDF too (never set by `main.ts`; the existing test extends).
- `tools/burn-id.mjs` (abuse runbook): accepts `s.<code>` and bare codes, derives `id` and `id_p` locally and sends only those (never a reveal). The runbook adds: deriving the id needs the code, which is also the key; the tool never fetches the blob.

### 11. Usage counters

Short secrets report `text` or `text-pass` (`kindFor` unchanged). The server could tell short creates apart (PUT), but a new label would change the closed set, the stats viewer and the privacy texts; not worth it now (open question 8).

### 12. Self-hosting

Nothing new to configure. Migration 0004 runs automatically (`user_version`). The PUT route, tombstones and the 1-day maximum apply. Docs: PUT must reach the server; tombstones are kept up to 8 days; no rate limit, as before.

### 13. check-dist and e2e

- check-dist (app and self-host): the word-list chunk exists under `assets/` and is referenced only by dynamic import from the entry chunk; it contains no `view=app` (the existing "only in the entry chunk" rule covers it); no new external origin; CSP line unchanged. Info: no word-list chunk (the info pages never load it).
- e2e (`test/e2e/short-links.spec.mjs`, three browsers): create short with and without passphrase, open by link, by the "Have a code?" field in both spellings and with a typo (nothing burned, real code still works afterwards), substitution attempt after reveal gets 412 (API level), Back after reveal shows nothing, the code is never in `history` after using the field.

## Interop matrix

| Opens ↓ / Link → | `#s.` link or code |
|---|---|
| old web (cached tab) | "This link is incomplete"; nothing burned |
| new web | works (both spellings, both variants) |
| CLI ≤ 0.5.0 | exit 3 "damaged or incomplete"; nothing burned |
| CLI 0.6.0 | works |

Writers: new web and CLI 0.6.0 against a router without PUT get 405 and store nothing (old self-host instances; a rolled-back Pages deployment).

## Rollout (hosted)

1. Owner approves the word list (decision 2) and migration 0004.
2. `pnpm db:migrate:remote` applies `0004_short.sql` (owner approval). Old code is unaffected.
3. One release from one commit with a green `pnpm check`: **info first** (texts), then **app** (router, page, CLI 0.6.0). No reader/writer split is needed: every short link is created by a build that also reads it.
4. Curl checks after the app deploy, in addition to the usual list: `PUT /api/secrets/<valid id>` without `If-None-Match` → 428; with it and ttl 172800 → 409 `maxTtl: 86400`; a full short round trip done by a throwaway script with `deriveFromCode` (PUT 201, status 200, POST reveal returns the bytes, second PUT on the same id → 412).
5. Rollback: an app rollback makes live short links show "incomplete" (not burned) for at most 1 day; the migration stays (harmless to old code).

## Texts that must change (all three profiles unless marked)

- `index.html`: the checkbox and note, created-view texts, "Have a code?", gone texts; summary list: one item on short links and that they are weaker.
- `how-it-works.html` (+ FAQPage JSON-LD for every changed or new answer):
  - Anatomy of a link: second example `onetimepass.pages.dev/#s.k7mq-x2fp-9dtw`: the code is both the address and the key; the page turns it into the id and the key with a slow calculation (PBKDF2-SHA-256, 600,000 rounds), the server gets only the id. Both spellings shown.
  - Stored / never stored: for short links, the id is kept (without data) for up to 7 days after expiry so nobody can store another secret under the same code; the code itself is never stored or sent.
  - Limits of protection: new item "Short links are weaker": 60 bits instead of 256; whoever obtains the stored data (including the host's 7-day recovery history, `site:onetimepass` only) could try codes; one chosen secret is far out of reach, but with very large computing power some short secret among many could be opened; add a passphrase or use the normal link for anything that matters.
  - FAQ new: "What is a short link, and how safe is it?" and "I mistyped a code: is the secret gone?" (no: a wrong code finds nothing; check the code; words with a typo are caught before anything is sent).
- `privacy.html`: `#secrets` (and its self-host variant): the tombstone sentence. Daily totals unchanged.
- `terms.html`: no change expected; `web-designer` checks the availability and limits paragraphs.
- `command-line.html` and `README.md`: `--short`, `--words`, codes for `get`/`status`, "Short links need CLI 0.6.0; older versions report them as damaged without using them up." README API section: the PUT route and its answers; link formats list.
- CLI help (`HELP_MAIN`, topics).
- `docs/self-hosting.md`: PUT, tombstones, nothing to configure. `docs/abuse-runbook.md`: burn by code.
- `CLAUDE.md` (in the final docs commit, owner-reviewed): link grammar, PUT route, tombstones, the word list freeze, 1-day maximum.
- `public/sitemap.xml` `lastmod` for changed pages.

## Saying a link aloud

### 1. Cheap aids in this feature (recommendation: do all three)

- **A list chosen for speech.** BIP39 avoids near-duplicates and has unique 4-letter prefixes; the four homophone pairs are replaced and an alias table maps one-member homophones (`won → one`). The check bits catch most mishearings locally. Worth it: costs a few hours and one owner review.
- **"Read aloud" on the created view:** large code, NATO spelling of the characters, words one per line. The alphabet has no `i l o u`, so no "is that an O or a zero" questions. Worth it: static text, no new risk.
- **Tolerant input:** any case, spaces, hyphens, `o/i/l` mapping, prefix completion of words, aliases, full-width characters via NFKC. Worth it; specified in decisions 1 and 2.

### 2. Live mode (Magic Wormhole style, as a shared clipboard): feasibility only

Idea: both pages stay open; the sender's page shows a very short code (e.g. `48-okay-pen`, a nameplate number plus two words, about 22 bits of PAKE secret); a PAKE run through the server gives both sides a key the server cannot learn, and each code can be tried once. Then the session is a two-way clipboard: either side pastes text, the other sees it and can copy it.

- **Transport.**
  - *Durable Object WebSocket relay*: DOs are on the Workers Free plan, SQLite-backed only; free limits 100,000 requests/day, 13,000 GB-s/day, 5 million rows read and 100,000 written per day, 5 GB stored (Cloudflare pricing page, read 2026-12-15). A WebSocket upgrade is one request; incoming messages count 20:1; with the Hibernation API idle sockets are not billed for duration. Pages Functions cannot define a DO class; the class has to live in a separately deployed Worker that the Pages project binds to (to be confirmed against the current Pages bindings documentation). That is a second deploy unit and a new Cloudflare resource (owner approval in the main session).
  - *D1 mailbox with polling*: each poll is a Functions request (100,000/day shared with the whole site) and each message a row write (100,000/day shared with secrets). One side polling once a second for 10 minutes is 600 requests; about 80 such sessions a day would exhaust the Functions quota and take the secret service down. Not viable.
  - *WebRTC data channel*: needs STUN/TURN servers, a third party (or Cloudflare's TURN service, a separate origin), exposes the peers' IP addresses to each other, and breaks "no external origins". Rejected.
  - Choice if built: **DO WebSocket with hibernation.**
- **PAKE.** WebCrypto has no PAKE and no general point arithmetic. A possible narrow path: CPace over X25519 (IRTF CFRG draft, not an RFC) uses WebCrypto X25519 `deriveBits` for both scalar multiplications (it accepts any u-coordinate as a public key), and needs own code only for the Elligator2 map, transcript hashing and the key confirmation. X25519 in WebCrypto is recent in all engines (versions to be verified per browser) and present in Node 22 and workerd. The map would be own BigInt field arithmetic, not constant time, unaudited, on a password-derived value. That conflicts with "do not fork the crypto"; the alternative, a bundled audited library (e.g. a noble-curves build), conflicts with "no runtime dependencies". Either needs an owner decision and an external review.
- **Messages.** From the PAKE key: HKDF into one AES-256-GCM key per direction plus key-confirmation MACs (a wrong code fails confirmation and closes the session for both: one guess per code). Nonce = 96-bit per-direction counter; AAD = direction and sequence number; the receiver accepts only the next sequence number (replay and reordering refused, a gap closes the session). Pad each message to the v2 text buckets (256 B, 1 KiB, 4 KiB, 16 KiB): yes, it is cheap and the relay sees otherwise exact sizes. The relay sees ciphertext, sizes and timing only.
- **Lifetime and abuse.** Idle timeout about 5 minutes, hard cap about 30 minutes, at most about 100 messages of at most 16 KiB per session, two participants exactly, closed when either side leaves; the DO keeps nothing after the session (no SQLite rows; in-memory only). Nameplates must be guessed: anyone can join random nameplates and burn sessions (Wormhole has the same weakness). With no rate limit, the shared 100,000 requests/day also makes live mode a lever to take the whole site down; a free relay for chat is possible within the caps.
- **CSP.** MDN notes that `connect-src 'self'` does not resolve to WebSocket schemes in all browsers (w3c/webappsec-csp issue 7). Safe choice: add `wss://onetimepass.pages.dev` explicitly (self-host: derived from `ONETIME_ORIGIN`), which changes the single CSP line, check-dist and the self-host profile, and must be tested in all three engines.
- **Clipboard.** Paste into a textarea plus Send (no permission prompt anywhere); `navigator.clipboard.readText` prompts or shows a paste callout differently per browser, so it is not the main path. Copy uses the existing `writeText` button. Clear all fields and close the socket on `pagehide`.
- **Self-host and CLI.** `node:http` has no WebSocket server; RFC 6455 handshake and framing would be written by hand (no dependencies), a few hundred lines plus tests. The CLI could use Node 22's global `WebSocket` client (`onetime live`).
- **Scope.** Text only. No files, no TCP/HTTP tunnel: a tunnel makes the site an open proxy (abuse, legal exposure under the DSA terms, quota), and files already have their own path.
- **Fit with the rules.** The server never sees keys (PAKE); the relay can try one guess per session, which is the same online bound as any attacker. Unlike the stored 60-bit code, nothing persists to attack offline.
- **Recommendation: later, as its own ADR**, after a per-IP rate limit exists (custom domain + WAF, or a paid plan), and only with an owner decision on the PAKE code path and an external review. Not now.

### 3. Other approaches

- **Digits as a third spelling.** The same 60 bits as 19 decimal digits in groups of 3 or 4 (2^60 > 10^18). Digits are understood across languages and on phone keypads; the page texts are English, but the people reading codes aloud may not be native speakers. Cheap (no list, same derivation). Recommendation: later, if users ask; the shape rules of decision 2 leave room (19 digits do not collide with 12 symbols or 6 words, but digits are also code symbols, so the rule would be "19 digits = decimal spelling").
- QR codes and NFC do not help speech and are out of scope.

## Task list (TDD order; `developer` → `frontend-dev` → `web-designer` → `code-reviewer`; all on `feat/short-links`, one after another)

| # | Agent | Test first, then code | Files |
|---|---|---|---|
| 1 | developer | `test/node/short-code.test.ts`: alphabet, normalisation table (`o/i/l`, `u` invalid, separators, NFKC full-width), 12-symbol length, uniform generation (each bit position), `formatCode`, `codeBytes` | `src/web/short-code.ts` |
| 2 | developer | word list proposal script (dev-only, `tools/`), owner approval; then `test/node/code-words.test.ts`: 2,048 entries, SHA-256 pinned, unique 4-letter prefixes, aliases never list words or prefixes, `toWords`/`parseWords` round trip over random codes, unknown-word position, check mismatch, prefix completion | `src/web/wordlist.ts`, `src/web/code-words.ts` |
| 3 | developer | `test/node/short-kdf.test.ts`: independent `node:crypto` implementation (`pbkdf2Sync`, `hkdfSync`, SHA-256 check) reproduces the vectors below and the word vectors of the frozen list; WebCrypto `deriveFromCode` equals it; Workers-runtime tests use `pbkdf2Iterations` | `short-code.ts` |
| 4 | developer | `test/web.test.ts` (link): `parseShortFragment` both spellings, case, percent-encoding, bad forms; `parseFragment` returns `"invalid"` for every short form | `src/web/link.ts` |
| 5 | developer | crypto: `encryptSecret` with `linkKey`; blob opens with the normal v2 path; invalid key refused | `src/web/crypto.ts` |
| 6 | developer | contract suite (both stores): PUT table of decision 6, concurrent PUTs on one id (exactly one 201), tombstone after reveal and after purge, tombstone expiry, `expectAtomicSql` for the new insert and unchanged reveal, counters only on 201; migration test (old rows keep working) | `migrations/0004_short.sql`, `src/worker/store*.ts`, `server/store-sqlite.ts`, `src/worker/index.ts`, `src/shared/limits.ts` (`SHORT_MAX_TTL_SECONDS`, `TOMBSTONE_MS`), `server/http.ts` (`isUpload`), `test/contract/api-contract.ts` |
| 7 | developer | `api.ts` `createShortSecret` (id echo check, 412, 409 maxTtl) | `src/web/api.ts` |
| 8 | developer | CLI 0.6.0: `--short`, `--words`, code inputs, joined word arguments, host-without-scheme links, no request on local errors (fake fetch sees nothing), 405 message, TTL refusal, `--file` refusal, stdout/stderr rules; `burn-id.mjs` with codes | `cli/core.ts`, `cli/main.ts`, `package.json`, `tools/burn-id.mjs`, `tools/build-cli.mjs` (banner), `test/cli-*.test.ts` |
| 9 | developer | check-dist rules of section 13 (red first with a fixture) | `tools/check-dist.mjs` |
| 10 | frontend-dev | DOM-free `phonetic.ts` and open-flow additions (variant probe, no Reveal without a status answer) with tests; then wiring: checkbox, TTL limit, created view, "Have a code?", lazy chunk, clearing; e2e spec | `src/web/main.ts`, `src/web/open-flow.ts`, `src/web/phonetic.ts`, `index.html` (structure), `src/web/style.css`, `test/e2e/short-links.spec.mjs` |
| 11 | web-designer | texts of the "Texts" section, JSON-LD equal to visible FAQ, sitemap `lastmod`, three profiles | `index.html` (copy), `how-it-works.html`, `privacy.html`, `command-line.html`, `README.md`, `docs/self-hosting.md`, `docs/abuse-runbook.md` |
| 12 | developer | `CLAUDE.md` rules (owner reviews), `pnpm check`, `pnpm e2e` | `CLAUDE.md` |
| 13 | code-reviewer | whole branch before the ff-merge: crypto vectors, PUT abuse cases, tombstone trigger, no code in URLs/stderr/logs, CSP | read-only |

Same-file conflicts: 1, 2 and 3 share `short-code.ts`; 6 touches every store file and the router; 8 is the only CLI task; 10 and 11 both edit `index.html` (structure first, then copy); 9 and 10 both affect the built output that check-dist reads, so 9 lands before 10 and 10 must keep it green. Everything runs sequentially on one branch.

## Test vectors (character spelling)

Computed on 2026-12-15 with `node:crypto` from the specification above (a scratch script, not the repo test); task 3's independent test must reproduce them exactly. Base64url without padding.

| Code | Code bytes (hex) | `id` | `id_p` | `K_link` |
|---|---|---|---|---|
| `0000-0000-0000` | `0000000000000000` | `3okJjECRGGhRG9MdTXWPAA` | `sJavO0TqA-4I1ld0OmBVnw` | `X2gEVN9D7vOKjp83QXfnCxOQqby46qsCSZehU4iW-eY` |
| `zzzz-zzzz-zzzz` | `0fffffffffffffff` | `5Iv7ZE3RT0NLeA5jN5289g` | `ITJwSiKGKkI3WaUNx2pAqg` | `lLUcGKA4di_dyJMYg9yWQR256tY-kqese9HHTg-zAH8` |
| `k7mq-x2fp-9dtw` | `099e97e89f64b75c` | `vfN1-6bQHXNzWo0xonkMjQ` | `rCIuvyVtH2LaHPDDFahk-Q` | `RdgVEvMsHbnvjxBz600iIdqgvS7iRlXlWDZxQVG73UQ` |

`S` for the three codes: `e3aa8d93…e897`, `a30fd7ba…e41c`, `59b8a1c5…4a04` (full values in the test). Check bits: 22, 40, 46. Words with the **unmodified** BIP39 list (illustration; final vectors come from the frozen list in task 2): `abandon-abandon-abandon-abandon-abandon-actress`, `zoo-zoo-zoo-zoo-zoo-wonder`, `okay-episode-pen-uncle-resemble-total`. The blob vectors (a fixed IV and plaintext under `K_link`) are added by task 3 from the existing v2 vector machinery.

## Risks

- The weakness is real and permanent for links already made; the texts must say it without understating (section 8 numbers).
- A wrong or hostile word list is forever: owner approval before freeze; the hash test prevents silent change.
- Users write codes into the path (`/s.…` without `#`): the created view steers to "enter the code on the home page".
- Two PBKDF2 runs for a short link with a passphrase (code, then passphrase): about twice the waiting time on slow phones.
- Tombstones add a write per short reveal on the D1 free quota.
- File overlap with any other branch touching `main.ts`, `index.html`, `cli/core.ts`, the stores or `how-it-works.html`: sequential branches only.

## Open questions for the owner (each with a recommendation)

1. **4 words or the full code in words?** Six BIP39 words carry the same 60 bits plus a check (decision 2). Four words cannot spell the same code: they would be a separate, shorter code (and the 12 characters would shrink with it). 4 words of a 4,096 list = 48 bits: first of 20,000 stored secrets cracked offline in about 11 GPU-days, one chosen secret about 302 GPU-years, online about 1 in 800 per week at the read quota; 4 BIP39 words = 44 bits: 17 GPU-hours and 19 GPU-years. **Recommendation: 6 words (same 60 bits).** The extra two words cost seconds; the 4-word version moves offline attacks from "a large project" to "a weekend".
2. **Live mode (PAKE + shared clipboard):** yes / no / later. **Recommendation: later**, separate ADR, only after a rate limit exists, and with a decision on own CPace code vs a bundled library plus an external review.
3. **Maximum TTL 1 day for short links, server-enforced.** **Recommendation: yes.**
4. **Passphrase with short links** (variant in the id, found by two status lookups). **Recommendation: yes**; it is the honest answer to "weaker".
5. **Tombstones for 7 days after expiry** (migration 0004, privacy text). **Recommendation: yes.** The alternative is to accept and document that an interceptor can replace the secret unnoticed.
6. **Word list:** BIP39 English (MIT) with `write`, `pear`, `piece`, `wear` replaced, owner approving the final list. **Recommendation: yes.**
7. **Display case:** lowercase as in the example, or uppercase (Crockford's own convention; avoids handwritten `q/g/9`). **Recommendation: lowercase** (easier on phones; a misread fails safely).
8. **Separate usage label for short links.** **Recommendation: no** (closed set and privacy texts stay as they are).
9. **KDF cost:** 600,000 iterations as in v2, or more (e.g. 2,000,000: attacker cost and waiting time both × 3.3). **Recommendation: 600,000**; the passphrase is the stronger lever.
10. **Digits as a third spelling.** **Recommendation: later**, if users ask.

## Owner decisions (2026-12-15)

All ten open-question recommendations above are accepted:

1. 6 words (BIP39 with the four homophones replaced, the same 60 bits plus a check).
2. Live mode later (a separate ADR, not now).
3. Maximum TTL of 1 day for short links.
4. Passphrase allowed.
5. Tombstones for 7 days after expiry.
6. Word list: BIP39 with the four replacements, the owner reviews the final list before deploy.
7. Lowercase display.
8. No new usage label.
9. 600,000 rounds.
10. Digits later.

## Deviations (tasks 1 to 7, 2026-12-15)

- **Word list (revised the same day by the owner's second decision).** 24 slots of BIP39 English are replaced, each keeping its place: the four homophones (`write` -> `yogurt`, `pear` -> `pickle`, `piece` -> `parcel`, `wear` -> `lantern`), `win` -> `umpire` (`when`/`win` merge for speakers who merge "wh" and "w"), `satoshi` -> `walrus` (a crypto name), and 18 words that read badly next to a secret or aloud in public: abuse -> tulip, accuse -> pajama, addict -> trowel, alcohol -> wombat, assault -> banjo, bomb -> oatmeal, bullet -> zipper, destroy -> jigsaw, dumb -> nutmeg, evil -> teapot, gun -> lagoon, horror -> lilac, nasty -> plaza, pistol -> salsa, rifle -> goblet, riot -> kimono, shoot -> pasta, ugly -> koala. Criteria and checks (CMU pronouncing dictionary, `tools/build-wordlist.mjs --cmudict`): common neutral nouns of 5 to 7 letters, unique 4-letter prefixes, no homophone and no one-letter variant of any list word, no word within one phoneme of another list word, nothing negative, violent or crypto-specific (`pansy`, `quiver`, `tavern` were rejected). `artefact` stays, with `artifact` as an alias. **Retired words are dropped from reading entirely** (not aliases): none shares its first 4 letters with a list word, so a retired word is reported as an unknown word at its position and is never read as another word (test-enforced); only the four homophones stay aliases (`write` -> `right` and so on), as the plan said. The list is generated by the dev-only `tools/build-wordlist.mjs` into `src/web/wordlist.ts` (BIP39 `english.txt`, pinned SHA-256 `2f5eed53...dbda`, is checked by the script). **SHA-256 of the final list** (one word per line, final newline): `02510d84cbf97b23641f79340ba3d02f8941de1f36bca3f2f21baf97d67849e3`, pinned in `test/node/code-words.test.ts`. (The first version of the list, with only the four homophones replaced, had hash `d6b398b2...26cf`; it never shipped.) The owner reviews the list before deploy.
- **Async parsers.** The check bits need SHA-256 (WebCrypto, asynchronous) and the word spelling needs the lazily loaded list, so `toWords`, `parseWords`, `parseCodeInput` and `parseShortFragment` return promises (the plan wrote a synchronous `parseShortFragment`). `parseCodeInput` (either spelling, also a pasted link) lives in `short-code.ts` as planned and loads `code-words.ts` with a dynamic `import()` only when the text is not a 12-symbol code. `normalizeCode` returns `{ code }` or `{ error: "length" | "character" }` so the page can show both messages; `parseWords` returns `{ code }` or `{ error: "count" | "word" (with position) | "check" }`.
- **Alias rule.** Read as: an alias is never a list word, is never exactly the first four letters of a list word (so `pare`, `tale`, `lone` are not aliases), and is not redundant (a longer alias whose first four letters already complete to its target, such as `licence`, is dropped). An alias of five letters or more may share its first four letters with another list word (`creak` reads as `creek`, not `cream`): an alias wins over prefix completion. 109 aliases, listed in `ALIASES` (`src/web/code-words.ts`), checked against the CMU dictionary except the spelling variants (`mum`, `yoghurt`, `artifact`).
- **`insertNewIfBelowCap` takes `now`** as an extra argument (the tombstone check needs the clock); the classification read is one statement for `counter`, `secrets` and `burnt`. `purgeExpired` runs the second DELETE (`burnt`) after the first. A database older than migration 0004 has no `burnt` table, so the migration tests that open old schemas delete expired rows directly instead of calling `purgeExpired`.
- **405 `Allow`.** Other methods on `/api/secrets/<id>` now answer `Allow: GET, PUT` (was `GET`).
- **Mismatched echo.** `createShortSecret` throws `ApiError(502)` when the server echoes another id; 412, 409 (`maxTtl`), 405 and 503 arrive as `ApiError` with the status.
- **Self-host.** `isUpload` counts `PUT /api/secrets/<id>` (one path segment) next to `POST /api/secrets`.

## Deviations (tasks 8 and 9, 2026-12-15)

- **CLI 0.6.0.** `--short` / `--words` on `send` and `gen` (`--words` implies `--short`); refused with `--file`, `gen --print-only`, and an explicit `--ttl` above 1 day, all at argument parsing (before anything is read). `get`/`status` read, through `parseOpenInput` in `cli/core.ts`: a link, `host/#s.<code>` (https assumed), `#s.<code>`, `s.<code>` and a bare code in either spelling. Words may be separate arguments only when there are at least three of them and none looks like a link (two arguments stay a usage error, as before). Prompt label is "Link or code (input hidden): ". A taken code (412) is replaced once; a second 412 exits 5. The CLI prints "Looking up the code..." on stderr during the slow step. Bundle size (`dist/cli/onetime.mjs`): 58,776 bytes before, 88,571 after (+29.8 KB: the 13.6 KB list, the code modules, help texts); the list is inlined (no dynamic import left in the single file), and the banner names the BIP39 MIT notice.
- **`burn-id.mjs`** takes the character spelling only (`s.<code>`, `#s.<code>`, a link, a bare code; o/i/l read as 0/1/1). It derives both ids with `node:crypto` and sends one reveal per id; the word spelling is refused with exit 2 (the tool is dependency-free JavaScript and does not carry the word list). A pre-existing id or link form is unchanged.
- **check-dist** recognises short-link code by its KDF label `onetime short v1` and the list by its first words. With code in an app or self-host build the list must be exactly one chunk under `assets/`, not the entry chunk, loaded only by dynamic import (no static import, not named in any page, no URL inside); info builds must contain neither; `cli/onetime.mjs` with short links must hold the list and import no local file. The rule is vacuous until the page is wired (a build without short-link code needs no list), so it is green now and starts to bite when the page imports the code. It already caught that `short-code.ts` kept its salt as a module-level constant, which bundlers keep as a side effect even when nothing uses it; the salt is now built inside `deriveFromCode`.
