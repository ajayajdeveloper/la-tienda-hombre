-- Customer accounts: sign in with a one-time code sent by email. No passwords.
--
-- Privacy by design (docs/DECISIONS.md section I):
-- - An account holds only an email, plus an optional name and phone to prefill
--   checkout. Addresses are NOT stored on the account; they live only on the
--   orders that needed them.
-- - Login codes and session tokens are stored as SHA-256 hashes, never as the
--   values themselves, so a database leak doesn't let anyone sign in.
-- - Deleting a user deletes their sessions and wishlist (ON DELETE CASCADE).
--   Their orders are kept for stock and accounting, but the personal details on
--   them are erased by the application (services/account.js).

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ,
  -- When the shopper ticked "I agree to the privacy notice" (DPDP Act: consent
  -- must be a clear action, and we must be able to show when it was given).
  privacy_accepted_at TIMESTAMPTZ NOT NULL
);
-- Emails are compared case-insensitively: Ajay@Gmail.com and ajay@gmail.com
-- are the same inbox, so they must be the same account.
CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

-- One row per code sent. Only the hash is stored. A code works once, for 10
-- minutes, and for at most 5 wrong guesses.
CREATE TABLE login_codes (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  used_at TIMESTAMPTZ
);
CREATE INDEX login_codes_email ON login_codes (lower(email), created_at DESC);

-- A signed-in browser. The cookie holds a random token; the table holds only
-- its hash, so even someone who reads this table can't use the sessions.
CREATE TABLE sessions (
  id SERIAL PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- The wishlist follows the account across devices.
CREATE TABLE wishlist_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

-- Orders placed while signed in (or guest orders claimed after verifying the
-- email) point at the account. SET NULL: deleting a user never deletes orders.
ALTER TABLE orders ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX orders_user ON orders (user_id, created_at DESC);
