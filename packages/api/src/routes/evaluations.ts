import { FastifyInstance } from "fastify";
import { z } from "zod";
import { PromptRegistry } from "../prompts/prompt-registry";
import { db } from "../lib/db";

const prompts = new PromptRegistry(db);

const PromoteSchema = z.object({ sandbox_version_id: z.number().int().positive() });

const RegisterSchema = z.object({
  name: z.string().min(1),
  env: z.enum(["sandbox", "production"]),
  template: z.string().min(1),
  scoring_config: z.object({
    weights: z.object({
      objection_handling: z.number(),
      close_progression: z.number(),
      authority_language: z.number(),
      pacing: z.number(),
      stage_adherence: z.number(),
    }),
    thresholds: z.object({
      minimum_pass_score: z.number(),
      coaching_trigger_score: z.number(),
      escalation_score: z.number(),
    }),
    objection_handling_rules: z.array(z.any()),
    stage_sequence: z.array(z.string()),
  }),
});

const ReplaySchema = z.object({
  prompt_version_id: z.number().int().positive(),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  org_id: z.string().uuid().optional(),
  rep_id: z.string().uuid().optional(),
  dry_run: z.boolean().default(false),
});

export async function evaluationRoutes(app: FastifyInstance) {
  // List all prompt versions
  app.get("/prompts", async (req, reply) => {
    const { rows } = await db.query(
      `SELECT id, name, version, env, variables, scoring_config, created_at, deprecated_at
       FROM prompt_versions
       ORDER BY name, env, version DESC`
    );
    return reply.send(rows);
  });

  // Get active prompt version per name+env
  app.get<{ Params: { name: string; env: string } }>(
    "/prompts/:name/:env/active",
    async (req, reply) => {
      const { name, env } = req.params;
      if (env !== "sandbox" && env !== "production") {
        return reply.code(400).send({ error: "env must be sandbox or production" });
      }
      try {
        const version = await prompts.getActive(name, env as "sandbox" | "production");
        return reply.send(version);
      } catch (err: any) {
        return reply.code(404).send({ error: err.message });
      }
    }
  );

  // Register a new prompt version
  app.post("/prompts", async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ errors: parsed.error.issues });

    const version = await prompts.register(
      parsed.data.name,
      parsed.data.env,
      parsed.data.template,
      parsed.data.scoring_config as any
    );

    return reply.code(201).send(version);
  });

  // Promote sandbox → production
  app.post("/prompts/promote", async (req, reply) => {
    const parsed = PromoteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ errors: parsed.error.issues });

    try {
      const promoted = await prompts.promote(parsed.data.sandbox_version_id);
      return reply.code(201).send(promoted);
    } catch (err: any) {
      return reply.code(400).send({ error: err.message });
    }
  });

  // Deprecate a prompt version
  app.delete<{ Params: { id: string } }>("/prompts/:id", async (req, reply) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return reply.code(400).send({ error: "invalid id" });
    await prompts.deprecate(id);
    return reply.code(204).send();
  });

  // Trigger a replay run
  app.post("/evaluations/replay", async (req, reply) => {
    const parsed = ReplaySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ errors: parsed.error.issues });

    // Enqueue replay job (Lambda invoke or BullMQ)
    const { enqueuReplay } = await import("../lib/queue");
    await enqueuReplay(parsed.data);

    return reply.code(202).send({ status: "replay_enqueued", ...parsed.data });
  });

  // Get scoring snapshot for a transcript
  app.get<{ Params: { transcript_id: string } }>(
    "/evaluations/:transcript_id",
    async (req, reply) => {
      const { rows } = await db.query(
        `SELECT es.*, pv.name AS prompt_name, pv.version AS prompt_version, pv.env
         FROM evaluation_snapshots es
         JOIN prompt_versions pv ON pv.id = es.prompt_version_id
         WHERE es.transcript_id = $1
         ORDER BY es.evaluated_at DESC`,
        [req.params.transcript_id]
      );

      if (!rows.length) return reply.code(404).send({ error: "not found" });
      return reply.send(rows);
    }
  );

  // Get coaching record for a call
  app.get<{ Params: { call_id: string } }>(
    "/coaching/:call_id",
    async (req, reply) => {
      const { rows } = await db.query(
        `SELECT * FROM coaching_records WHERE call_id = $1`,
        [req.params.call_id]
      );
      if (!rows.length) return reply.code(404).send({ error: "not found" });
      return reply.send(rows[0]);
    }
  );

  // List quarantined transcripts
  app.get("/evaluations/quarantine", async (req, reply) => {
    const { rows } = await db.query(
      `SELECT * FROM quarantined_transcripts ORDER BY quarantined_at DESC LIMIT 100`
    );
    return reply.send(rows);
  });
}
