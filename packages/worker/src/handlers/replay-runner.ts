import { db } from "../lib/db";
import { handler as evaluationOrchestrator } from "./evaluation-orchestrator";
import { logger } from "../lib/logger";

export interface ReplayJob {
  prompt_version_id: number;
  from_date: string;
  to_date: string;
  org_id?: string;
  rep_id?: string;
  dry_run?: boolean; // score without writing to coaching_records
}

export interface ReplayResult {
  transcript_id: string;
  call_id: string;
  baseline_score: number | null;   // score from original evaluation
  replay_score: number;            // score from this replay run
  delta: number | null;
  status: "ok" | "schema_error" | "openai_error";
}

// ─── Handler ──────────────────────────────────────────────────────────────────

export async function handler(job: ReplayJob): Promise<void> {
  const { prompt_version_id, from_date, to_date, org_id, rep_id, dry_run = false } = job;

  logger.info({ prompt_version_id, from_date, to_date, dry_run }, "replay.start");

  // 1. Fetch transcripts in range
  const { rows: transcripts } = await db.query<{
    transcript_id: string;
    call_id: string;
    rep_id: string;
    org_id: string;
    raw_text: string;
    duration_ms: number;
    baseline_score: number | null;
  }>(
    `SELECT
       t.id           AS transcript_id,
       t.call_id,
       t.rep_id,
       t.org_id,
       t.raw_text,
       t.duration_ms,
       es.overall_score AS baseline_score
     FROM transcripts t
     LEFT JOIN evaluation_snapshots es
       ON es.transcript_id = t.id
       AND es.prompt_version_id = (
         SELECT MIN(pv.id) FROM prompt_versions pv
         WHERE pv.name = 'transcript-evaluation'
           AND pv.env = 'production'
       )
     WHERE t.recorded_at BETWEEN $1 AND $2
       ${org_id ? "AND t.org_id = $3" : ""}
       ${rep_id ? `AND t.rep_id = $${org_id ? 4 : 3}` : ""}
     ORDER BY t.recorded_at ASC`,
    [from_date, to_date, ...(org_id ? [org_id] : []), ...(rep_id ? [rep_id] : [])]
  );

  logger.info({ count: transcripts.length }, "replay.transcripts_loaded");

  const results: ReplayResult[] = [];

  // 2. Re-evaluate each transcript against the target prompt version
  for (const tx of transcripts) {
    let status: ReplayResult["status"] = "ok";
    let replay_score = 0;

    try {
      const result = await evaluationOrchestrator({
        transcript_id: dry_run ? `dry_${tx.transcript_id}` : tx.transcript_id,
        call_id: tx.call_id,
        rep_id: tx.rep_id,
        org_id: tx.org_id,
        transcript_text: tx.raw_text,
        duration_ms: tx.duration_ms,
        prompt_version_id,
      });

      replay_score = result.overall_score;
    } catch (err: any) {
      status = err.message?.includes("schema") ? "schema_error" : "openai_error";
      logger.warn({ transcript_id: tx.transcript_id, err: err.message }, "replay.transcript_failed");
    }

    results.push({
      transcript_id: tx.transcript_id,
      call_id: tx.call_id,
      baseline_score: tx.baseline_score,
      replay_score,
      delta: tx.baseline_score != null ? replay_score - tx.baseline_score : null,
      status,
    });
  }

  // 3. Persist replay run summary
  const successful = results.filter((r) => r.status === "ok");
  const avgDelta =
    successful.filter((r) => r.delta != null).reduce((sum, r) => sum + r.delta!, 0) /
    (successful.length || 1);

  await db.query(
    `INSERT INTO replay_runs
       (prompt_version_id, from_date, to_date, org_id, rep_id, dry_run,
        total_count, success_count, avg_score_delta, results, ran_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
    [
      prompt_version_id,
      from_date,
      to_date,
      org_id ?? null,
      rep_id ?? null,
      dry_run,
      results.length,
      successful.length,
      avgDelta,
      JSON.stringify(results),
    ]
  );

  logger.info(
    {
      prompt_version_id,
      total: results.length,
      success: successful.length,
      avg_delta: avgDelta.toFixed(2),
    },
    "replay.complete"
  );
}
