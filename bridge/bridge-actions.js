// Public read-only deterministic verification actions shared with every Open Agentic Website.
import {
  FLOAT32_PRESETS,
  LEAN_REPO_URL,
  PRECISION_REPO_URL,
  SQL_RULE_CATALOG,
  auditFloat32Step,
  auditSqlRewrite,
} from "../js/verifier-engine.js";

class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "get_desk_state",
      description: "Read the public SQL rewrite rule catalog, Lean 4 theorem repository links, and float32 scientific presets offered by ProofGate Desk. Pure read; returns no private visitor data.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        sqlRules: SQL_RULE_CATALOG.map((r) => ({ ...r })),
        float32Presets: FLOAT32_PRESETS.map((p) => ({ ...p })),
        pageFacts: {
          siteTitle: "ProofGate Desk",
          leanRepoUrl: LEAN_REPO_URL,
          precisionRepoUrl: PRECISION_REPO_URL,
          authorUrl: "https://zuhalsicimkaradavut.com",
        },
      }),
    });

    actions.register({
      name: "audit_sql_rewrite",
      description: "Run the deterministic Kleene three-valued logic SQL rewrite verifier and return SOUND or UNSOUND, the exact Lean 4 theorem name, and concrete row-level counterexample outputs.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ruleId"],
        properties: {
          ruleId: {
            type: "string",
            enum: SQL_RULE_CATALOG.map((r) => r.id),
            description: "Rule id from website_get_desk_state.",
          },
          outerNullable: { type: "boolean", description: "True if outer/left column is nullable." },
          innerNullable: { type: "boolean", description: "True if subquery/right column is nullable." },
          outerGuarded: { type: "boolean", description: "Rule 1 only: Django guarded NOT (x IN (...) AND x IS NOT NULL)." },
          checkNotNull: { type: "boolean", description: "Rule 1 only: PostgreSQL CHECK (col IS NOT NULL) note." },
        },
      },
      execute: (args) => auditSqlRewrite(args),
    });

    actions.register({
      name: "audit_float32_step",
      description: "Run the deterministic IEEE-754 binary32 mantissa extinction and ULP auditor for base + delta, returning exact float32 vs float64 sums, surviving mantissa bits (0 to 24), relative loss, and verdict.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["base", "delta"],
        properties: {
          base: { type: "number", description: "Finite physical baseline value." },
          delta: { type: "number", description: "Non-zero finite update increment." },
        },
      },
      execute: (args) => auditFloat32Step(args),
    });
  }
}

export const registerActions = BridgeActions.registerActions;
