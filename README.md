# conv-intel

AI-powered conversation intelligence platform for high-volume outbound SDR and appointment-setting operations.

## Overview

Replaces manual QA with a scalable transcript evaluation engine — analyzing thousands of recorded calls daily with deterministic, versioned scoring behavior across sandbox and production environments.

**Target verticals:** Real estate, roofing, B2B lead generation

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  React Native (mobile call capture)                         │
└────────────────────────┬────────────────────────────────────┘
                         │ upload
┌────────────────────────▼────────────────────────────────────┐
│  Fastify API  (TypeScript)                                  │
│  - Call ingestion                                           │
│  - Prompt version management                                │
│  - Evaluation config CRUD                                   │
│  - Coaching report delivery                                 │
└──────────┬───────────────────────────┬──────────────────────┘
           │ enqueue                   │ read/write
┌──────────▼──────────┐   ┌───────────▼──────────────────────┐
│  Redis (BullMQ)     │   │  PostgreSQL                       │
│  - transcript jobs  │   │  - prompt versions (immutable)    │
│  - retry handling   │   │  - eval configs & thresholds      │
│  - concurrency ctrl │   │  - scoring snapshots              │
└──────────┬──────────┘   │  - call records & results         │
           │ consume      └───────────────────────────────────┘
┌──────────▼──────────────────────────────────────────────────┐
│  AWS Lambda workers                                         │
│  ┌─────────────────┐  ┌──────────────────────────────────┐  │
│  │ TranscriptIngest│  │ EvaluationOrchestrator           │  │
│  │ - Whisper API   │  │ - stage classification           │  │
│  │ - segmentation  │  │ - objection extraction           │  │
│  │ - timeline map  │  │ - close progression analysis     │  │
│  └─────────────────┘  │ - authority-language scoring     │  │
│                       │ - pacing analysis                │  │
│                       │ - Zod schema validation          │  │
│                       └──────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

## Monorepo Structure

```
conv-intel/
├── packages/
│   ├── api/                  # Fastify + TypeScript API server
│   │   └── src/
│   │       ├── routes/       # REST endpoints
│   │       ├── services/     # Business logic
│   │       ├── prompts/      # Prompt registry & versioning
│   │       └── middleware/   # Auth, validation, error handling
│   ├── worker/               # AWS Lambda handlers
│   │   └── src/handlers/
│   │       ├── transcript-ingest.ts
│   │       ├── evaluation-orchestrator.ts
│   │       └── replay-runner.ts
│   ├── shared/               # Shared types, schemas, utils
│   │   └── src/
│   │       ├── schemas/      # Zod schemas (AI output validation)
│   │       ├── types/        # Domain types
│   │       └── utils/        # Scoring, formatting helpers
│   └── mobile/               # React Native call capture app
├── infra/                    # AWS CDK stack definitions
├── migrations/               # PostgreSQL schema migrations
├── scripts/                  # Replay tooling, seed scripts
├── docker-compose.yml        # Local dev (Postgres + Redis)
└── turbo.json
```

## Key Design Decisions

### Centralized Prompt Orchestration
Scoring logic is **not** embedded in Lambda functions. All prompt templates, objection classifiers, buying-signal detectors, scoring thresholds, coaching rules, and stage definitions live as **immutable versioned rows** in PostgreSQL. Sales leadership can adjust scoring behavior without redeployment.

### Evaluation Reproducibility
- Every evaluation references a pinned `prompt_version_id`
- Replay tooling re-runs historical transcripts against any prompt version
- Prompt trace logs capture exact inputs/outputs for regression analysis
- Structured evaluation snapshots enable before/after scoring comparisons after prompt updates

### AI Output Safety
All OpenAI structured outputs pass through **Zod schema validation** before entering downstream scoring pipelines. Malformed AI responses are quarantined, logged, and retried — never forwarded to frontend coaching data.

## Transcript Intelligence Pipeline

Each call flows through a multi-stage evaluation workflow:

1. **Ingest** — Whisper transcription, speaker diarization, timeline mapping
2. **Segmentation** — Speaker turn extraction, stage boundary detection
3. **Classification** — Call stage labeling (opener / pitch / objection-handle / close)
4. **Signal Extraction** — Objection types, buying signals, authority language, pacing
5. **Scoring** — Weighted rubric evaluation against versioned config
6. **Coaching** — Targeted feedback generation per rep per call
7. **Snapshot** — Immutable result record for audit and replay

## Getting Started

### Prerequisites
- Node.js 20+
- Docker (for local Postgres + Redis)
- AWS CLI (for Lambda deployments)
- OpenAI API key
- Whisper API access

### Local Development

```bash
# Install dependencies
pnpm install

# Start infrastructure
docker-compose up -d

# Run migrations
pnpm migrate:latest

# Seed prompt versions and eval configs
pnpm seed:prompts

# Start API server
pnpm dev --filter=api

# Start worker (local Lambda emulation)
pnpm dev --filter=worker
```

### Environment Variables

```bash
# API
DATABASE_URL=postgresql://...
REDIS_URL=redis://localhost:6379
OPENAI_API_KEY=sk-...
PROMPT_ENV=sandbox|production

# Worker
AWS_REGION=us-east-1
LAMBDA_ENV=sandbox|production
WHISPER_API_KEY=...
```

## Evaluation Config Management

```bash
# Promote sandbox prompt version to production
pnpm prompts:promote --version=42

# Replay historical transcripts against a prompt version
pnpm replay --prompt-version=42 --from=2024-01-01 --to=2024-01-31

# Diff scoring output between two prompt versions
pnpm scoring:diff --baseline=40 --candidate=42
```

## Testing

```bash
pnpm test              # Unit tests
pnpm test:integration  # Integration (requires local infra)
pnpm test:eval         # Evaluation determinism checks
```

## License

MIT
