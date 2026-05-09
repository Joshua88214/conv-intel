import OpenAI from "openai";
import { z } from "zod";
import { EvaluationOutputSchema } from "@conv-intel/shared/schemas/evaluation";
import { PromptRegistry } from "@conv-intel/api/prompts/prompt-registry";
import { db } from "../lib/db";
import { logger } from "../lib/logger";

const openai = new OpenAI();
const prompts = new PromptRegistry(db);

export interface EvaluationJob {
  transcript_id: string;
  call_id: string;
  rep_id: string;
  org_id: string;
  transcript_text: string;
  duration_ms: number;
  prompt_version_id?: number; // omit for active version; provide for replay
}

// ─── Handler ──────────────────────────────────────────────────────────────────

export async function handler(event: EvaluationJob) {
  const { transcript_id, call_id, rep_id, org_id, transcript_text, duration_ms } = event;
  const env = (process.env.LAMBDA_ENV ?? "sandbox") as "sandbox" | "production";

  logger.info({ transcript_id, call_id, env }, "evaluation.start");

  // 1. Resolve prompt version (pinned for replay, active for live)
  const promptVersion = event.prompt_version_id
    ? await prompts.getById(event.prompt_version_id)
    : await prompts.getActive("transcript-evaluation", env);

  // 2. Render prompt with call context
  const renderedPrompt = prompts.render(promptVersion.template, {
    transcript: transcript_text,
    duration_seconds: String(Math.round(duration_ms / 1000)),
    scoring_config: JSON.stringify(promptVersion.scoring_config),
  });

  // 3. Call OpenAI with structured output enforcement
  let rawOutput: unknown;
  try {
    const response = await openai.chat.completions.create({
      model: "gpt-4o-2024-08-06",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are an expert sales call evaluator. Respond only with valid JSON matching the required schema.",
        },
        { role: "user", content: renderedPrompt },
      ],
      temperature: 0, // deterministic
    });

    rawOutput = JSON.parse(response.choices[0].message.content ?? "{}");
  } catch (err) {
    logger.error({ transcript_id, err }, "evaluation.openai_failure");
    await quarantineTranscript(transcript_id, "openai_error", String(err));
    throw err;
  }

  // 4. Zod validation — malformed AI outputs never reach downstream
  const parsed = EvaluationOutputSchema.safeParse({
    ...rawOutput,
    transcript_id,
    prompt_version_id: promptVersion.id,
    evaluated_at: new Date().toISOString(),
  });

  if (!parsed.success) {
    logger.error(
      { transcript_id, issues: parsed.error.issues },
      "evaluation.schema_validation_failure"
    );
    await quarantineTranscript(
      transcript_id,
      "schema_validation_failure",
      JSON.stringify(parsed.error.issues)
    );
    throw new Error(`Schema validation failed for transcript ${transcript_id}`);
  }

  const evaluation = parsed.data;

  // 5. Persist evaluation snapshot (immutable — append only)
  await db.query(
    `INSERT INTO evaluation_snapshots
       (transcript_id, call_id, rep_id, org_id, prompt_version_id, result, overall_score, evaluated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (transcript_id, prompt_version_id) DO NOTHING`,
    [
      transcript_id,
      call_id,
      rep_id,
      org_id,
      promptVersion.id,
      JSON.stringify(evaluation),
      evaluation.overall_score,
      evaluation.evaluated_at,
    ]
  );

  // 6. Write coaching record for frontend delivery
  await db.query(
    `INSERT INTO coaching_records
       (rep_id, org_id, call_id, transcript_id, summary, bullets, overall_score, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (call_id) DO UPDATE
       SET summary = EXCLUDED.summary,
           bullets = EXCLUDED.bullets,
           overall_score = EXCLUDED.overall_score`,
    [
      rep_id,
      org_id,
      call_id,
      transcript_id,
      evaluation.coaching_summary,
      JSON.stringify(evaluation.coaching_bullets),
      evaluation.overall_score,
    ]
  );

  logger.info(
    {
      transcript_id,
      prompt_version_id: promptVersion.id,
      overall_score: evaluation.overall_score,
      env,
    },
    "evaluation.complete"
  );

  return { transcript_id, overall_score: evaluation.overall_score };
}

// ─── Quarantine ───────────────────────────────────────────────────────────────

async function quarantineTranscript(
  transcriptId: string,
  reason: string,
  detail: string
): Promise<void> {
  await db.query(
    `INSERT INTO quarantined_transcripts (transcript_id, reason, detail, quarantined_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (transcript_id) DO UPDATE SET reason = EXCLUDED.reason, detail = EXCLUDED.detail`,
    [transcriptId, reason, detail]
  );
}
