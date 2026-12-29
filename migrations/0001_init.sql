CREATE TABLE creators (
  handle TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  instagram TEXT NOT NULL,
  bio_code TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  edit_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE terms (
  handle TEXT PRIMARY KEY REFERENCES creators(handle),
  terms_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handle TEXT NOT NULL,
  brand_origin TEXT NOT NULL,
  offer_json TEXT NOT NULL,
  decision TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX offers_by_brand ON offers (handle, brand_origin, created_at);
