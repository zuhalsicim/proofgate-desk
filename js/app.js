// Page controller for ProofGate Desk.
// Exported as App.page so site-actions.js and site.js share exact page state and rules.
import {
  FLOAT32_PRESETS,
  LEAN_REPO_URL,
  PRECISION_REPO_URL,
  SQL_RULE_CATALOG,
  auditFloat32Step,
  auditSqlRewrite,
  computeSha256Hex,
} from "./verifier-engine.js";

class ProofGatePage {
  constructor() {
    this.version = 0;
    this.sealedReceipts = [];
    this.lastSqlAudit = auditSqlRewrite({
      ruleId: "rule01_not_in",
      outerNullable: true,
      innerNullable: true,
      outerGuarded: false,
      checkNotNull: false,
    });
    this.lastFloat32Audit = auditFloat32Step({ base: 288.15, delta: 1e-5 });
    this.stagedFindings = [
      {
        index: 1,
        kind: "sql",
        verdict: this.lastSqlAudit.verdict,
        summary: `${this.lastSqlAudit.ruleTitle} -> ${this.lastSqlAudit.verdict} (${this.lastSqlAudit.leanTheorem})`,
        details: structuredClone(this.lastSqlAudit),
      },
    ];
    this.wireUi();
    this.renderAll();
  }

  ruleIds() {
    return SQL_RULE_CATALOG.map((r) => r.id);
  }

  getPageFacts() {
    return {
      siteTitle: document.querySelector("#site-title")?.textContent.trim() || "ProofGate Desk",
      scopeSummary: document.querySelector("#scope-summary")?.textContent.trim() || "",
      leanRepoUrl: document.querySelector("#lean-repo-link")?.getAttribute("href") || LEAN_REPO_URL,
      precisionRepoUrl: document.querySelector("#precision-repo-link")?.getAttribute("href") || PRECISION_REPO_URL,
      authorUrl: document.querySelector("#author-link")?.getAttribute("href") || "https://zuhalsicimkaradavut.com",
    };
  }

  getState() {
    return {
      version: this.version,
      sqlRules: SQL_RULE_CATALOG.map((r) => ({ ...r })),
      float32Presets: FLOAT32_PRESETS.map((p) => ({ ...p })),
      lastSqlAudit: this.lastSqlAudit ? structuredClone(this.lastSqlAudit) : null,
      lastFloat32Audit: this.lastFloat32Audit ? structuredClone(this.lastFloat32Audit) : null,
      stagedCount: this.stagedFindings.length,
      stagedFindings: this.stagedFindings.map((f) => structuredClone(f)),
      sealedReceiptCount: this.sealedReceipts.length,
      latestSealedReceipt: this.sealedReceipts.length
        ? structuredClone(this.sealedReceipts[this.sealedReceipts.length - 1])
        : null,
      pageFacts: this.getPageFacts(),
    };
  }

  runSqlAudit(args) {
    return auditSqlRewrite(args);
  }

  runFloat32Audit(args) {
    return auditFloat32Step(args);
  }

  stageFinding(args) {
    const kind = String(args?.kind || "");
    if (kind !== "sql" && kind !== "float32") {
      return { ok: false, field: "kind", reason: 'kind must be "sql" or "float32".' };
    }
    let result;
    if (kind === "sql") {
      result = auditSqlRewrite(args);
      if (!result.ok) return result;
      this.lastSqlAudit = result;
    } else {
      result = auditFloat32Step(args);
      if (!result.ok) return result;
      this.lastFloat32Audit = result;
    }
    if (this.stagedFindings.length >= 20) {
      return { ok: false, field: "stagedFindings", reason: "Dossier holds at most 20 staged findings. Seal or remove one first." };
    }
    const entry = {
      index: this.stagedFindings.length + 1,
      kind,
      verdict: result.verdict,
      summary: kind === "sql"
        ? `${result.ruleTitle} -> ${result.verdict} (${result.leanTheorem})`
        : `float32(${result.base} + ${result.delta}) -> ${result.verdict} (${result.relativeUpdateLossPct}% loss, ${result.survivingMantissaBits}/24 bits)`,
      details: result,
    };
    this.stagedFindings.push(entry);
    this.version += 1;
    this.clearRefusal("#dossier-error");
    this.renderAll();
    return {
      ok: true,
      version: this.version,
      stagedCount: this.stagedFindings.length,
      stagedEntry: structuredClone(entry),
    };
  }

  removeFinding(zeroBasedIndex) {
    if (!Number.isInteger(zeroBasedIndex) || zeroBasedIndex < 0 || zeroBasedIndex >= this.stagedFindings.length) {
      return { ok: false, field: "index", reason: "Finding index out of range." };
    }
    this.stagedFindings.splice(zeroBasedIndex, 1);
    this.stagedFindings.forEach((item, i) => { item.index = i + 1; });
    this.version += 1;
    this.clearRefusal("#dossier-error");
    this.renderAll();
    return { ok: true, version: this.version, stagedCount: this.stagedFindings.length };
  }

  checkSealReceipt(args) {
    const reviewer = String(args?.reviewerName || "").trim();
    if (!reviewer) {
      return { ok: false, field: "reviewerName", reason: "Please provide a reviewer name (1 to 80 characters)." };
    }
    if (reviewer.length > 80) {
      return { ok: false, field: "reviewerName", reason: "Reviewer name must be 80 characters or fewer." };
    }
    if (this.stagedFindings.length === 0) {
      return { ok: false, field: "stagedFindings", reason: "Stage at least one SQL or float32 audit finding before sealing a receipt." };
    }
    if (args?.expectedVersion !== this.version) {
      return {
        ok: false,
        field: "expectedVersion",
        reason: `Dossier version changed (expected ${args?.expectedVersion}, current ${this.version}). Read the desk state again before sealing.`,
      };
    }
    const unsoundCount = this.stagedFindings.filter((f) => f.verdict === "UNSOUND" || f.verdict === "EXTINCTION").length;
    return {
      ok: true,
      reviewerName: reviewer,
      findingCount: this.stagedFindings.length,
      unsoundCount,
      version: this.version,
      findingsPreview: this.stagedFindings.map((f) => f.summary).join(" | "),
    };
  }

  async sealReceipt(args, slyData = {}) {
    const check = this.checkSealReceipt(args);
    if (!check.ok) {
      return check;
    }
    const receiptId = `PG-${String(this.sealedReceipts.length + 1).padStart(4, "0")}`;
    const canonicalPayload = {
      receiptId,
      reviewerName: check.reviewerName,
      dossierVersion: this.version,
      findings: this.stagedFindings.map((f) => ({
        kind: f.kind,
        verdict: f.verdict,
        summary: f.summary,
      })),
    };
    const sha256 = await computeSha256Hex(canonicalPayload);
    const receipt = {
      receiptId,
      reviewerName: check.reviewerName,
      findingCount: check.findingCount,
      unsoundCount: check.unsoundCount,
      sha256,
      findings: canonicalPayload.findings,
      hasPrivateTicket: Boolean(slyData && slyData.internal_ticket),
    };
    this.sealedReceipts.push(receipt);
    this.stagedFindings = [];
    this.version += 1;
    this.clearRefusal("#dossier-error");
    this.renderAll();
    return {
      ok: true,
      version: this.version,
      receipt: structuredClone(receipt),
      sly_data: {
        last_receipt_id: `${receiptId}:${sha256.slice(0, 12)}`,
      },
    };
  }

  clearRefusal(selector) {
    const el = document.querySelector(selector);
    if (el) el.textContent = "";
  }

  wireUi() {
    const sqlSelect = document.querySelector("#sql-rule");
    if (sqlSelect && sqlSelect.options && sqlSelect.options.length === 0) {
      for (const rule of SQL_RULE_CATALOG) {
        sqlSelect.append(new Option(rule.title, rule.id));
      }
    }
    const f32Preset = document.querySelector("#f32-preset");
    if (f32Preset && f32Preset.options && f32Preset.options.length === 0) {
      for (const preset of FLOAT32_PRESETS) {
        f32Preset.append(new Option(preset.label, preset.id));
      }
    }

    const runSqlBtn = document.querySelector("#btn-run-sql");
    if (runSqlBtn) {
      runSqlBtn.addEventListener("click", () => {
        const res = this.runSqlAudit(this.readSqlForm());
        if (res.ok) {
          this.lastSqlAudit = res;
          this.renderSqlOutput();
        }
      });
    }
    const stageSqlBtn = document.querySelector("#btn-stage-sql");
    if (stageSqlBtn) {
      stageSqlBtn.addEventListener("click", () => {
        const res = this.stageFinding({ kind: "sql", ...this.readSqlForm() });
        if (!res.ok) {
          const err = document.querySelector("#dossier-error");
          if (err) err.textContent = res.reason;
        }
      });
    }

    if (f32Preset) {
      f32Preset.addEventListener("change", () => {
        const chosen = FLOAT32_PRESETS.find((p) => p.id === f32Preset.value);
        if (!chosen) return;
        const baseEl = document.querySelector("#f32-base");
        const deltaEl = document.querySelector("#f32-delta");
        if (baseEl) baseEl.value = String(chosen.base);
        if (deltaEl) deltaEl.value = String(chosen.delta);
        const res = this.runFloat32Audit({ base: chosen.base, delta: chosen.delta });
        if (res.ok) {
          this.lastFloat32Audit = res;
          this.renderFloat32Output();
        }
      });
    }

    const runF32Btn = document.querySelector("#btn-run-f32");
    if (runF32Btn) {
      runF32Btn.addEventListener("click", () => {
        const res = this.runFloat32Audit(this.readFloat32Form());
        if (res.ok) {
          this.lastFloat32Audit = res;
          this.renderFloat32Output();
        }
      });
    }
    const stageF32Btn = document.querySelector("#btn-stage-f32");
    if (stageF32Btn) {
      stageF32Btn.addEventListener("click", () => {
        const res = this.stageFinding({ kind: "float32", ...this.readFloat32Form() });
        if (!res.ok) {
          const err = document.querySelector("#dossier-error");
          if (err) err.textContent = res.reason;
        }
      });
    }

    const sealBtn = document.querySelector("#btn-seal-dossier");
    if (sealBtn) {
      sealBtn.addEventListener("click", async () => {
        const nameEl = document.querySelector("#reviewer-name");
        const ticketEl = document.querySelector("#private-ticket");
        const res = await this.sealReceipt(
          { reviewerName: nameEl?.value || "", expectedVersion: this.version },
          ticketEl?.value ? { internal_ticket: ticketEl.value } : {}
        );
        if (!res.ok) {
          const err = document.querySelector("#dossier-error");
          if (err) err.textContent = res.reason;
        } else if (nameEl) {
          nameEl.value = "";
        }
      });
    }
  }

  readSqlForm() {
    return {
      ruleId: document.querySelector("#sql-rule")?.value || "rule01_not_in",
      outerNullable: Boolean(document.querySelector("#sql-outer-null")?.checked),
      innerNullable: Boolean(document.querySelector("#sql-inner-null")?.checked),
      outerGuarded: Boolean(document.querySelector("#sql-outer-guarded")?.checked),
      checkNotNull: Boolean(document.querySelector("#sql-check-not-null")?.checked),
    };
  }

  readFloat32Form() {
    return {
      base: Number(document.querySelector("#f32-base")?.value ?? 288.15),
      delta: Number(document.querySelector("#f32-delta")?.value ?? 1e-5),
    };
  }

  renderAll() {
    this.renderSqlOutput();
    this.renderFloat32Output();
    this.renderDossier();
    this.renderReceipts();
  }

  renderSqlOutput() {
    const out = document.querySelector("#sql-output");
    if (!out || !this.lastSqlAudit) return;
    const r = this.lastSqlAudit;
    out.textContent = [
      `Verdict: ${r.verdict} (${r.leanTheorem})`,
      `Original:  ${r.originalQuery}`,
      `Rewritten: ${r.rewrittenQuery}`,
      `Original rows:  ${JSON.stringify(r.originalRows)}`,
      `Rewritten rows: ${JSON.stringify(r.rewrittenRows)}`,
      r.explanation,
      r.pgNote || "",
    ].filter(Boolean).join("\n");
  }

  renderFloat32Output() {
    const out = document.querySelector("#f32-output");
    if (!out || !this.lastFloat32Audit) return;
    const r = this.lastFloat32Audit;
    out.textContent = [
      `Verdict: ${r.verdict} (${r.survivingMantissaBits}/24 mantissa bits survive; ${r.relativeUpdateLossPct}% update lost)`,
      `float32 sum: ${r.sumF32}  vs  float64 sum: ${r.sumF64}`,
      `Applied delta in float32: ${r.appliedDeltaF32}  (ULP at base = ${r.ulpAtBase})`,
      `IEEE-754 binary32(base): sign=${r.ieee754Bits.sign} exp=${r.ieee754Bits.exponent} mantissa=${r.ieee754Bits.mantissa}`,
      r.recommendation,
    ].join("\n");

    const bitStrip = document.querySelector("#f32-bits");
    if (bitStrip && typeof document.createElement === "function") {
      bitStrip.textContent = "";
      const renderGroup = (bitsStr, cls, extinguishedStart = 99) => {
        for (let i = 0; i < bitsStr.length; i += 1) {
          const span = document.createElement("span");
          span.className = i >= extinguishedStart ? "bit bit-lost" : `bit ${cls}`;
          span.textContent = bitsStr[i];
          bitStrip.append(span);
        }
      };
      renderGroup(r.ieee754Bits.sign, "bit-sign");
      renderGroup(r.ieee754Bits.exponent, "bit-exp");
      const aliveMantissaBits = Math.max(0, r.survivingMantissaBits - 1);
      renderGroup(r.ieee754Bits.mantissa, "bit-man", aliveMantissaBits);
    }
  }

  renderDossier() {
    const verEl = document.querySelector("#dossier-version");
    if (verEl) verEl.textContent = `v${this.version} (${this.stagedFindings.length} staged)`;
    const listEl = document.querySelector("#dossier-list");
    if (!listEl) return;
    listEl.textContent = "";
    if (this.stagedFindings.length === 0) {
      listEl.textContent = "No findings staged yet. Run an audit and click Stage to Dossier.";
      return;
    }
    for (let i = 0; i < this.stagedFindings.length; i += 1) {
      const f = this.stagedFindings[i];
      if (typeof document.createElement === "function") {
        const li = document.createElement("li");
        li.textContent = `${f.index}. ${f.summary} `;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-small";
        btn.textContent = "Remove";
        btn.addEventListener("click", () => this.removeFinding(i));
        li.append(btn);
        listEl.append(li);
      }
    }
  }

  renderReceipts() {
    const el = document.querySelector("#sealed-receipts");
    if (!el) return;
    if (this.sealedReceipts.length === 0) {
      el.textContent = "No receipts sealed in this session yet.";
      return;
    }
    el.textContent = this.sealedReceipts
      .map((r) => `${r.receiptId} | reviewer=${r.reviewerName} | findings=${r.findingCount} (hazards=${r.unsoundCount}) | sha256=${r.sha256}`)
      .join("\n");
  }
}

export class App {
  static page = new ProofGatePage();
}
