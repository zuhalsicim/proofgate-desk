// Integration and verification tests for ProofGate Desk.
// Run: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { buildToolTable, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

const NETWORK_NAME = "proofgate_desk";
const BASE = "http://localhost:8080";
const CALL_BUDGET = 16000;

globalThis.document = StubDocument.fromHtml(
  await readFile(new URL("../index.html", import.meta.url), "utf8"),
  `${BASE}/`
);
globalThis.Option = StubOption;

const { registerActions } = await import("../site-actions.js");
const { registerActions: registerBridgeActions } = await import("../bridge/bridge-actions.js");
const { AssistantMount } = await import("../site.js");
const { App } = await import("../js/app.js");

async function loadBundle() {
  const config = JSON.parse(await readFile(new URL(`../${NETWORK_NAME}.network.json`, import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  return { config, manifest, network: new AgentNetwork(config, NETWORK_NAME) };
}

function scope() {
  return { base: BASE, network: NETWORK_NAME };
}

async function makeRegistry() {
  const registry = new ActionRegistry();
  await registerActions({ register: registry.register.bind(registry, scope()) });
  return registry;
}

function makeContext(loaded, registry, model, confirm) {
  return {
    network: loaded.network,
    manifest: loaded.manifest,
    actions: registry,
    baseOrigin: BASE,
    displayOrigin: new URL(BASE).host,
    trace: new TraceBus(),
    isTop: true,
    frontMan: loaded.network.findFrontMan(),
    history: [],
    llm: model,
    confirmWebsiteActions: confirm,
  };
}

function actionRef(registry, name) {
  const entry = registry.catalog(scope()).find((e) => e.name === name);
  assert.ok(entry, `Action ${name} must be registered`);
  return entry.ref;
}

test("network validates cleanly and stays within CALL_BUDGET", async () => {
  const loaded = await loadBundle();
  const validation = validateNetwork(loaded.network);
  assert.deepEqual(validation.errors, []);

  const registry = await makeRegistry();
  const ctx = makeContext(loaded, registry, new ScriptedModel([]), async () => true);

  for (const name of ["proofgate_coordinator", "receipt_sealer"]) {
    const spec = loaded.network.getAgentSpec(name);
    const table = await buildToolTable(ctx, spec, [], null);
    const promptSize = (spec.instructions || "").length + JSON.stringify(table.openAiTools || []).length;
    assert.ok(promptSize <= CALL_BUDGET, `${name} prompt+tools ${promptSize} > ${CALL_BUDGET}`);
  }

  for (const toolName of loaded.manifest.actions.agentTools) {
    const entry = registry.catalog(scope()).find((e) => e.name === toolName);
    assert.ok(entry, `Manifest tool ${toolName} missing from registry`);
    assert.equal(entry.availability, "local-only");
  }
});

test("deterministic SQL 3VL audits cover Lean 4 theorems and counterexamples", async () => {
  const registry = await makeRegistry();
  const runSql = async (args) => {
    const plan = registry.prepare({ kind: "action", action: actionRef(registry, "audit_sql_rewrite"), arguments: args });
    const [receipt] = await registry.execute(plan, async () => true, "test-sql");
    assert.equal(receipt.status, "succeeded");
    return receipt.result;
  };

  const r1Bad = await runSql({ ruleId: "rule01_not_in", outerNullable: true, innerNullable: true, outerGuarded: false });
  assert.equal(r1Bad.verdict, "UNSOUND");
  assert.equal(r1Bad.leanTheorem, "SqlScorecard.rule01_unsound_nullable");
  assert.deepEqual(r1Bad.originalRows, []);
  assert.deepEqual(r1Bad.rewrittenRows, [1, 3, null]);

  const r1DjangoOk = await runSql({ ruleId: "rule01_not_in", outerNullable: true, innerNullable: false, outerGuarded: true });
  assert.equal(r1DjangoOk.verdict, "SOUND");
  assert.equal(r1DjangoOk.leanTheorem, "SqlScorecard.rule01_sound_guarded");
  assert.deepEqual(r1DjangoOk.originalRows, r1DjangoOk.rewrittenRows);

  const r1DjangoBad = await runSql({ ruleId: "rule01_not_in", outerNullable: true, innerNullable: true, outerGuarded: true });
  assert.equal(r1DjangoBad.verdict, "UNSOUND");
  assert.equal(r1DjangoBad.leanTheorem, "SqlScorecard.rule01_unsound_guarded_nullable");

  const r11Bad = await runSql({ ruleId: "rule11_except_not_exists", outerNullable: true, innerNullable: true });
  assert.equal(r11Bad.verdict, "UNSOUND");
  assert.equal(r11Bad.leanTheorem, "SqlScorecard.rule11_except_unsound_nullable");
  assert.deepEqual(r11Bad.originalRows, [1]);
  assert.deepEqual(r11Bad.rewrittenRows, [1, null]);

  const r3Ok = await runSql({ ruleId: "rule03_neq", outerNullable: true });
  assert.equal(r3Ok.verdict, "SOUND");
  assert.equal(r3Ok.leanTheorem, "SqlScorecard.rule03_sound_always");
});

test("deterministic float32 mantissa extinction audit detects silent update drop", async () => {
  const registry = await makeRegistry();
  const runF32 = async (args) => {
    const plan = registry.prepare({ kind: "action", action: actionRef(registry, "audit_float32_step"), arguments: args });
    const [receipt] = await registry.execute(plan, async () => true, "test-f32");
    assert.equal(receipt.status, "succeeded");
    return receipt.result;
  };

  const climate = await runF32({ base: 288.15, delta: 1e-5 });
  assert.equal(climate.verdict, "EXTINCTION");
  assert.equal(climate.appliedDeltaF32, 0);
  assert.equal(climate.relativeUpdateLossPct, 100);

  const safe = await runF32({ base: 0.0, delta: 1e-5 });
  assert.equal(safe.verdict, "SOUND");
  assert.equal(safe.survivingMantissaBits, 24);

  const badZero = await runF32({ base: 1.0, delta: 0 });
  assert.equal(badZero.ok, false);
});

test("staging, confirmation dialog, decline, version check, and SHA-256 seal work end-to-end", async () => {
  const loaded = await loadBundle();
  const registry = await makeRegistry();

  // Without a confirmation callback, irreversible tool is not offered to receipt_sealer
  const noConfirmCtx = makeContext(loaded, registry, new ScriptedModel([]), undefined);
  const sealerSpec = loaded.network.getAgentSpec("receipt_sealer");
  const noConfirmTable = await buildToolTable(noConfirmCtx, sealerSpec, [], null);
  assert.equal(noConfirmTable.toolByName.get("website_seal_audit_receipt"), undefined);

  // Initial dossier starts with 1 example finding at v0; stage one more SQL and one float32 finding
  const stageSql = registry.prepare({
    kind: "action",
    action: actionRef(registry, "stage_finding"),
    arguments: { kind: "sql", ruleId: "rule11_except_not_exists", outerNullable: true, innerNullable: true },
  });
  const [res1] = await registry.execute(stageSql, async () => true, "stage-1");
  assert.equal(res1.result.ok, true);
  assert.equal(res1.result.stagedCount, 2);

  const stageF32 = registry.prepare({
    kind: "action",
    action: actionRef(registry, "stage_finding"),
    arguments: { kind: "float32", base: 288.15, delta: 1e-5 },
  });
  const [res2] = await registry.execute(stageF32, async () => true, "stage-2");
  assert.equal(res2.result.ok, true);
  const currentVersion = res2.result.version;

  // Dialog content reflects real state and refuses stale version
  const validDialog = AssistantMount.dialogContent({
    action: "seal_audit_receipt",
    origin: BASE,
    effect: "irreversible",
    arguments: { reviewerName: "Zuhal", expectedVersion: currentVersion },
  });
  assert.equal(validDialog.refusal, undefined);
  assert.equal(validDialog.details.Reviewer, "Zuhal");
  assert.match(validDialog.details["Staged findings"], /3 \(3 hazards\)/);

  const staleDialog = AssistantMount.dialogContent({
    action: "seal_audit_receipt",
    origin: BASE,
    effect: "irreversible",
    arguments: { reviewerName: "Zuhal", expectedVersion: currentVersion - 1 },
  });
  assert.ok(staleDialog.refusal);

  // Decline returns null and changes nothing
  const sealPlan = registry.prepare({
    kind: "action",
    action: actionRef(registry, "seal_audit_receipt"),
    arguments: { reviewerName: "Zuhal", expectedVersion: currentVersion },
  });
  const declinedRes = await registry.execute(sealPlan, async () => false, "seal-decline");
  assert.equal(declinedRes, null);
  assert.equal(App.page.getState().stagedCount, 3);

  // Approve seals with 64-char SHA-256 hex, puts last_receipt_id in slyData (not result), and clears staging
  const [approved] = await registry.execute(sealPlan, async () => true, "seal-approve");
  assert.equal(approved.status, "succeeded");
  assert.equal(approved.result.ok, true);
  assert.equal(approved.result.sly_data, undefined);
  assert.match(approved.slyData.last_receipt_id, /^PG-0001:[0-9a-f]{12}$/);
  assert.match(approved.result.receipt.sha256, /^[0-9a-f]{64}$/);
  assert.equal(App.page.getState().stagedCount, 0);
  assert.equal(App.page.getState().sealedReceiptCount, 1);
});

test("scripted model runs proofgate_coordinator end-to-end", async () => {
  const loaded = await loadBundle();
  const registry = await makeRegistry();
  const model = new ScriptedModel([
    { tool: "website_audit_sql_rewrite", arguments: { ruleId: "rule02_count", outerNullable: true } },
    { text: "Rewriting COUNT(*) to COUNT(col) is UNSOUND when col is nullable (SqlScorecard.rule02_unsound_nullable)." },
  ]);
  const ctx = makeContext(loaded, registry, model, async () => true);
  const out = await runAgent(ctx, loaded.network.findFrontMan(), "Check COUNT(*) to COUNT(col) on a nullable column.");
  assert.match(out.text, /rule02_unsound_nullable/);
  assert.equal(model.toolResults(1)[0].result.verdict, "UNSOUND");
});

test("bridge shares three public read actions with callerOrigins=['*']", async () => {
  const defs = [];
  await registerBridgeActions({ register: (d) => defs.push(d) });
  const names = defs.map((d) => d.name).sort();
  assert.deepEqual(names, ["audit_float32_step", "audit_sql_rewrite", "get_desk_state"]);
  for (const d of defs) {
    assert.equal(d.availability, "bridge");
    assert.equal(d.effect, "read");
    assert.deepEqual(d.callerOrigins, ["*"]);
  }
  const sqlDef = defs.find((d) => d.name === "audit_sql_rewrite");
  const out = await sqlDef.execute({ ruleId: "rule01_not_in", outerNullable: false, innerNullable: false });
  assert.equal(out.verdict, "SOUND");
  assert.equal(out.leanTheorem, "SqlScorecard.rule01_sound_not_null");
});
