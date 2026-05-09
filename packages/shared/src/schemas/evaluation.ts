import { z } from "zod";

// ─── Enums ────────────────────────────────────────────────────────────────────

export const CallStageSchema = z.enum([
  "opener",
  "discovery",
  "pitch",
  "objection_handle",
  "close_attempt",
  "follow_up",
  "disqualified",
]);

export const ObjectionTypeSchema = z.enum([
  "price",
  "timing",
  "authority",
  "need",
  "trust",
  "competitor",
  "not_interested",
  "callback_request",
  "unknown",
]);

export const BuyingSignalStrengthSchema = z.enum(["strong", "moderate", "weak", "none"]);

export const CloseOutcomeSchema = z.enum([
  "appointment_set",
  "callback_scheduled",
  "info_requested",
  "hard_no",
  "voicemail",
  "hung_up",
]);

// ─── Speaker Turn ─────────────────────────────────────────────────────────────

export const SpeakerTurnSchema = z.object({
  speaker: z.enum(["rep", "prospect"]),
  start_ms: z.number().int().nonnegative(),
  end_ms: z.number().int().nonnegative(),
  text: z.string().min(1),
  stage: CallStageSchema,
});

// ─── Objection ────────────────────────────────────────────────────────────────

export const ObjectionSchema = z.object({
  type: ObjectionTypeSchema,
  prospect_text: z.string(),
  rep_response_text: z.string().nullable(),
  handled: z.boolean(),
  handling_quality_score: z.number().min(0).max(10).nullable(),
  turn_index: z.number().int().nonnegative(),
});

// ─── Buying Signal ────────────────────────────────────────────────────────────

export const BuyingSignalSchema = z.object({
  strength: BuyingSignalStrengthSchema,
  trigger_text: z.string(),
  signal_type: z.enum([
    "timeline_mention",
    "budget_mention",
    "authority_confirmation",
    "interest_statement",
    "question_about_offer",
    "competitor_mention",
  ]),
  turn_index: z.number().int().nonnegative(),
});

// ─── Pacing Analysis ─────────────────────────────────────────────────────────

export const PacingAnalysisSchema = z.object({
  rep_talk_ratio: z.number().min(0).max(1),
  avg_pause_duration_ms: z.number().nonnegative(),
  interruption_count: z.number().int().nonnegative(),
  filler_word_rate: z.number().min(0).max(1),
  pacing_score: z.number().min(0).max(10),
});

// ─── Authority Language ───────────────────────────────────────────────────────

export const AuthorityLanguageSchema = z.object({
  score: z.number().min(0).max(10),
  qualifying_phrases: z.array(z.string()),
  weak_phrases: z.array(z.string()),
  decision_maker_confirmed: z.boolean(),
});

// ─── Close Progression ───────────────────────────────────────────────────────

export const CloseProgressionSchema = z.object({
  attempts: z.number().int().nonnegative(),
  outcome: CloseOutcomeSchema,
  trial_close_used: z.boolean(),
  assumptive_language_used: z.boolean(),
  close_score: z.number().min(0).max(10),
});

// ─── Stage Classification ─────────────────────────────────────────────────────

export const StageClassificationSchema = z.object({
  stages_detected: z.array(CallStageSchema),
  stage_sequence_score: z.number().min(0).max(10),
  skipped_stages: z.array(CallStageSchema),
  opener_hook_quality: z.number().min(0).max(10),
});

// ─── Full Evaluation Output (validated from OpenAI structured output) ─────────

export const EvaluationOutputSchema = z.object({
  transcript_id: z.string().uuid(),
  prompt_version_id: z.number().int().positive(),
  turns: z.array(SpeakerTurnSchema),
  objections: z.array(ObjectionSchema),
  buying_signals: z.array(BuyingSignalSchema),
  pacing: PacingAnalysisSchema,
  authority_language: AuthorityLanguageSchema,
  close_progression: CloseProgressionSchema,
  stage_classification: StageClassificationSchema,
  overall_score: z.number().min(0).max(100),
  coaching_summary: z.string().max(2000),
  coaching_bullets: z.array(z.string()).max(10),
  disqualified: z.boolean(),
  disqualification_reason: z.string().nullable(),
  evaluated_at: z.string().datetime(),
});

export type EvaluationOutput = z.infer<typeof EvaluationOutputSchema>;
export type SpeakerTurn = z.infer<typeof SpeakerTurnSchema>;
export type Objection = z.infer<typeof ObjectionSchema>;
export type BuyingSignal = z.infer<typeof BuyingSignalSchema>;
export type CloseProgression = z.infer<typeof CloseProgressionSchema>;
export type CallStage = z.infer<typeof CallStageSchema>;
