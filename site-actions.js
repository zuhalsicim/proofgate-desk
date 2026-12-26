// Registers ProofGate Desk operations with the browser agent runtime.
import { App } from "./js/app.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.getDeskStateAction());
    actions.register(SiteActions.auditSqlRewriteAction());
    actions.register(SiteActions.auditFloat32StepAction());
    actions.register(SiteActions.stageFindingAction());
    actions.register(SiteActions.sealAuditReceiptAction());
  }

  static getDeskStateAction() {
    return {
      name: "get_desk_state",
      description: "Read the SQL rewrite rule catalog, float32 scientific presets, staged dossier findings, current dossier version, sealed receipts, and page links. Call this before answering about rules, presets, or dossier state, and again in the same turn before sealing a receipt.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => App.page.getState(),
    };
  }

  static auditSqlRewriteAction() {
    return {
      name: "audit_sql_rewrite",
      description: "Run the deterministic Kleene three-valued logic SQL rewrite verifier and return SOUND or UNSOUND, the exact Lean 4 theorem name, and concrete row-level counterexample outputs. Read-only: changes nothing on the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ruleId"],
        properties: {
          ruleId: {
            type: "string",
            enum: App.page.ruleIds(),
            description: "Rule id from website_get_desk_state.",
          },
          outerNullable: {
            type: "boolean",
            description: "True if the outer/left column can contain NULL.",
          },
          innerNullable: {
            type: "boolean",
            description: "True if the subquery/right column can contain NULL (or unmatched left rows exist for Rule 5).",
          },
          outerGuarded: {
            type: "boolean",
            description: "Rule 1 only: true for Django's NOT (x IN (...) AND x IS NOT NULL) guarded predicate.",
          },
          checkNotNull: {
            type: "boolean",
            description: "Rule 1 only: true if non-nullability comes only from a PostgreSQL CHECK (col IS NOT NULL) constraint.",
          },
        },
      },
      execute: (args) => App.page.runSqlAudit(args),
    };
  }

  static auditFloat32StepAction() {
    return {
      name: "audit_float32_step",
      description: "Run the deterministic IEEE-754 binary32 mantissa extinction and ULP auditor for base + delta, returning exact float32 vs float64 sums, surviving mantissa bits (0 to 24), relative update loss, and verdict. Read-only: changes nothing on the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["base", "delta"],
        properties: {
          base: {
            type: "number",
            description: "Finite physical baseline value, such as 288.15 or -1024.",
          },
          delta: {
            type: "number",
            description: "Non-zero finite update increment, such as 0.00001.",
          },
        },
      },
      execute: (args) => App.page.runFloat32Audit(args),
    };
  }

  static stageFindingAction() {
    return {
      name: "stage_finding",
      description: "Call only when the visitor asks to add an audit check to their visible dossier. Runs either a SQL rewrite audit (kind='sql' with ruleId and optional nullability booleans) or a float32 audit (kind='float32' with base and delta), updates the page, and returns the new dossier version.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: {
          kind: {
            type: "string",
            enum: ["sql", "float32"],
            description: "Audit type to stage.",
          },
          ruleId: {
            type: "string",
            enum: App.page.ruleIds(),
            description: "Required when kind is 'sql'.",
          },
          outerNullable: {
            type: "boolean",
            description: "SQL audit option: outer column nullable.",
          },
          innerNullable: {
            type: "boolean",
            description: "SQL audit option: inner column nullable.",
          },
          outerGuarded: {
            type: "boolean",
            description: "SQL Rule 1 option: guarded NOT (x IN (...) AND x IS NOT NULL).",
          },
          checkNotNull: {
            type: "boolean",
            description: "SQL Rule 1 option: PostgreSQL CHECK (col IS NOT NULL) note.",
          },
          base: {
            type: "number",
            description: "Required when kind is 'float32'.",
          },
          delta: {
            type: "number",
            description: "Required when kind is 'float32'.",
          },
        },
      },
      execute: (args) => App.page.stageFinding(args),
    };
  }

  static sealAuditReceiptAction() {
    return {
      name: "seal_audit_receipt",
      description: "Seal the staged dossier findings into an immutable Web Crypto SHA-256 verification receipt and clear the staging list. First ask the visitor for reviewerName. In the same turn, call website_get_desk_state first to read the current version for expectedVersion. The browser shows a confirmation dialog before running. Any internal_ticket stays private in sly_data.",
      effect: "irreversible",
      slyData: {
        reads: ["internal_ticket"],
        writes: ["last_receipt_id"],
      },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["reviewerName", "expectedVersion"],
        properties: {
          reviewerName: {
            type: "string",
            minLength: 1,
            maxLength: 80,
            description: "Name or handle of the reviewer sealing the dossier.",
          },
          expectedVersion: {
            type: "integer",
            minimum: 0,
            description: "Current dossier version read from website_get_desk_state in this turn.",
          },
        },
      },
      execute: (args, context) => App.page.sealReceipt(args, context?.slyData || {}),
    };
  }
}

export const registerActions = SiteActions.registerActions;
