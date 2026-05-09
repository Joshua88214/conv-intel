import { Pool } from "pg";

export type PromptEnv = "sandbox" | "production";

export interface PromptVersion {
  id: number;
  name: string;
  version: number;
  env: PromptEnv;
  template: string;
  variables: string[];
  scoring_config: ScoringConfig;
  created_at: Date;
  deprecated_at: Date | null;
}

export interface ScoringConfig {
  weights: {
    objection_handling: number;
    close_progression: number;
    authority_language: number;
    pacing: number;
    stage_adherence: number;
  };
  thresholds: {
    minimum_pass_score: number;
    coaching_trigger_score: number;
    escalation_score: number;
  };
  objection_handling_rules: ObjectionRule[];
  stage_sequence: string[];
}

export interface ObjectionRule {
  type: string;
  expected_response_pattern: string;
  max_handling_score: number;
}

// ─── Prompt Registry ──────────────────────────────────────────────────────────

export class PromptRegistry {
  private cache = new Map<string, PromptVersion>();

  constructor(private db: Pool) {}

  /**
   * Fetch the active prompt version for a given name and environment.
   * Caches within request lifetime — never stale between requests.
   */
  async getActive(name: string, env: PromptEnv): Promise<PromptVersion> {
    const cacheKey = `${name}:${env}`;
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey)!;

    const { rows } = await this.db.query<PromptVersion>(
      `SELECT * FROM prompt_versions
       WHERE name = $1 AND env = $2 AND deprecated_at IS NULL
       ORDER BY version DESC
       LIMIT 1`,
      [name, env]
    );

    if (!rows[0]) throw new Error(`No active prompt version: ${name}@${env}`);

    this.cache.set(cacheKey, rows[0]);
    return rows[0];
  }

  /**
   * Fetch a specific version by ID — used for replay and audit.
   */
  async getById(id: number): Promise<PromptVersion> {
    const { rows } = await this.db.query<PromptVersion>(
      `SELECT * FROM prompt_versions WHERE id = $1`,
      [id]
    );
    if (!rows[0]) throw new Error(`Prompt version not found: ${id}`);
    return rows[0];
  }

  /**
   * Register a new immutable prompt version.
   * New versions never overwrite existing rows — append-only.
   */
  async register(
    name: string,
    env: PromptEnv,
    template: string,
    scoringConfig: ScoringConfig
  ): Promise<PromptVersion> {
    const { rows: existing } = await this.db.query(
      `SELECT MAX(version) AS max_version FROM prompt_versions WHERE name = $1 AND env = $2`,
      [name, env]
    );

    const nextVersion = (existing[0]?.max_version ?? 0) + 1;
    const variables = extractVariables(template);

    const { rows } = await this.db.query<PromptVersion>(
      `INSERT INTO prompt_versions (name, version, env, template, variables, scoring_config)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [name, nextVersion, env, template, JSON.stringify(variables), JSON.stringify(scoringConfig)]
    );

    return rows[0];
  }

  /**
   * Promote a sandbox version to production by cloning it with env=production.
   */
  async promote(sandboxVersionId: number): Promise<PromptVersion> {
    const source = await this.getById(sandboxVersionId);
    if (source.env !== "sandbox") {
      throw new Error(`Cannot promote non-sandbox version: ${sandboxVersionId}`);
    }
    return this.register(source.name, "production", source.template, source.scoring_config);
  }

  /**
   * Deprecate a version — does not delete, preserves audit trail.
   */
  async deprecate(id: number): Promise<void> {
    await this.db.query(
      `UPDATE prompt_versions SET deprecated_at = NOW() WHERE id = $1`,
      [id]
    );
  }

  /**
   * Render a prompt template with runtime variables.
   */
  render(template: string, vars: Record<string, string>): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (!(key in vars)) throw new Error(`Missing prompt variable: ${key}`);
      return vars[key];
    });
  }
}

function extractVariables(template: string): string[] {
  const matches = template.matchAll(/\{\{(\w+)\}\}/g);
  return [...new Set([...matches].map((m) => m[1]))];
}
