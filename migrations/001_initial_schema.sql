-- Migration: 001_initial_schema.sql
-- Conv-Intel Platform — Core Schema

-- ── Extensions ────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── Prompt Versions ───────────────────────────────────────────────────────────
-- Immutable append-only. Never UPDATE or DELETE rows.

CREATE TABLE prompt_versions (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  version         INTEGER NOT NULL,
  env             TEXT NOT NULL CHECK (env IN ('sandbox', 'production')),
  template        TEXT NOT NULL,
  variables       JSONB NOT NULL DEFAULT '[]',
  scoring_config  JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deprecated_at   TIMESTAMPTZ,

  UNIQUE (name, version, env)
);

CREATE INDEX idx_prompt_versions_active
  ON prompt_versions (name, env, version DESC)
  WHERE deprecated_at IS NULL;

-- ── Transcripts ───────────────────────────────────────────────────────────────

CREATE TABLE transcripts (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  call_id       UUID NOT NULL,
  rep_id        UUID NOT NULL,
  org_id        UUID NOT NULL,
  raw_text      TEXT NOT NULL,
  segments      JSONB NOT NULL DEFAULT '[]',
  duration_ms   INTEGER NOT NULL,
  recorded_at   TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_transcripts_call_id ON transcripts (call_id);
CREATE INDEX idx_transcripts_rep_id ON transcripts (rep_id);
CREATE INDEX idx_transcripts_org_id ON transcripts (org_id);
CREATE INDEX idx_transcripts_recorded_at ON transcripts (recorded_at);

-- ── Evaluation Snapshots ──────────────────────────────────────────────────────
-- Immutable. One row per (transcript_id, prompt_version_id) pair.

CREATE TABLE evaluation_snapshots (
  id                SERIAL PRIMARY KEY,
  transcript_id     UUID NOT NULL REFERENCES transcripts (id),
  call_id           UUID NOT NULL,
  rep_id            UUID NOT NULL,
  org_id            UUID NOT NULL,
  prompt_version_id INTEGER NOT NULL REFERENCES prompt_versions (id),
  result            JSONB NOT NULL,
  overall_score     NUMERIC(5, 2) NOT NULL,
  evaluated_at      TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE (transcript_id, prompt_version_id)
);

CREATE INDEX idx_eval_snapshots_transcript ON evaluation_snapshots (transcript_id);
CREATE INDEX idx_eval_snapshots_rep ON evaluation_snapshots (rep_id, evaluated_at DESC);
CREATE INDEX idx_eval_snapshots_org ON evaluation_snapshots (org_id, evaluated_at DESC);
CREATE INDEX idx_eval_snapshots_score ON evaluation_snapshots (overall_score);

-- ── Coaching Records ──────────────────────────────────────────────────────────

CREATE TABLE coaching_records (
  id              SERIAL PRIMARY KEY,
  call_id         UUID UNIQUE NOT NULL,
  transcript_id   UUID NOT NULL REFERENCES transcripts (id),
  rep_id          UUID NOT NULL,
  org_id          UUID NOT NULL,
  summary         TEXT NOT NULL,
  bullets         JSONB NOT NULL DEFAULT '[]',
  overall_score   NUMERIC(5, 2) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_coaching_rep ON coaching_records (rep_id, created_at DESC);
CREATE INDEX idx_coaching_org ON coaching_records (org_id, created_at DESC);

-- ── Quarantined Transcripts ───────────────────────────────────────────────────

CREATE TABLE quarantined_transcripts (
  transcript_id   UUID PRIMARY KEY,
  reason          TEXT NOT NULL,
  detail          TEXT,
  quarantined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Replay Runs ───────────────────────────────────────────────────────────────

CREATE TABLE replay_runs (
  id                  SERIAL PRIMARY KEY,
  prompt_version_id   INTEGER NOT NULL REFERENCES prompt_versions (id),
  from_date           DATE NOT NULL,
  to_date             DATE NOT NULL,
  org_id              UUID,
  rep_id              UUID,
  dry_run             BOOLEAN NOT NULL DEFAULT FALSE,
  total_count         INTEGER NOT NULL,
  success_count       INTEGER NOT NULL,
  avg_score_delta     NUMERIC(6, 3),
  results             JSONB NOT NULL DEFAULT '[]',
  ran_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Prompt Trace Logs ─────────────────────────────────────────────────────────
-- Raw input/output capture for debugging and regression analysis.

CREATE TABLE prompt_trace_logs (
  id                SERIAL PRIMARY KEY,
  transcript_id     UUID,
  prompt_version_id INTEGER NOT NULL REFERENCES prompt_versions (id),
  rendered_prompt   TEXT NOT NULL,
  raw_output        JSONB,
  validation_passed BOOLEAN NOT NULL,
  validation_errors JSONB,
  latency_ms        INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_trace_logs_version ON prompt_trace_logs (prompt_version_id, created_at DESC);
CREATE INDEX idx_trace_logs_failed ON prompt_trace_logs (created_at DESC)
  WHERE validation_passed = FALSE;
