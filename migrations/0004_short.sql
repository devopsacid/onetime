-- Short links (docs/plans/short-links.md): the client chooses the id of a short secret (PUT /api/secrets/<id>).
-- client_id = 1 marks those rows. When one is deleted (revealed or purged) its id is remembered, without any data, until
-- 7 days after the secret's planned expiry, so nobody who saw a code can store a substitute under it.
-- Rows made by POST keep client_id 0 and never leave a tombstone.
ALTER TABLE secrets ADD COLUMN client_id INTEGER NOT NULL DEFAULT 0;

CREATE TABLE burnt (
  id TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);

CREATE INDEX burnt_until ON burnt (until);

CREATE TRIGGER secrets_burnt AFTER DELETE ON secrets WHEN OLD.client_id = 1
BEGIN
  INSERT OR REPLACE INTO burnt (id, until) VALUES (OLD.id, OLD.expires_at + 604800000);
END;
