-- Commons tables/v1 native provider schema (PostgreSQL 15+)
-- License: AGPL-3.0-or-later
-- Applied by apps/api's migration runner (lexical order, recorded in
-- schema_migrations). Copy or symlink this file into apps/api/migrations/ as
-- 0NN_commons_tables.sql, or run runMigrations(pool, 'plugins/tables/migrations').
-- Idempotent: safe to run twice.

CREATE SCHEMA IF NOT EXISTS commons_tables;

CREATE TABLE IF NOT EXISTS commons_tables.tables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS commons_tables.fields (
  table_id TEXT NOT NULL REFERENCES commons_tables.tables(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'text', 'longText', 'number', 'boolean', 'date', 'datetime',
    'singleSelect', 'multiSelect', 'email', 'url', 'link-to-row', 'attachment-ref'
  )),
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  position INTEGER NOT NULL,
  PRIMARY KEY (table_id, name)
);

-- `data` holds only fields that currently have a value: clearing a field
-- removes its key, so "cleared" and "never set" are the same state.
CREATE TABLE IF NOT EXISTS commons_tables.records (
  table_id TEXT NOT NULL REFERENCES commons_tables.tables(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (table_id, id)
);

-- Append-only. Rows survive deletion of the record they describe, and
-- deliberately have no foreign key to records. `version` is the record
-- version after the action (the last version for a delete).
CREATE TABLE IF NOT EXISTS commons_tables.audit (
  seq BIGSERIAL PRIMARY KEY,
  table_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  actor TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  changes JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX IF NOT EXISTS audit_row_idx ON commons_tables.audit (table_id, row_id, seq);
