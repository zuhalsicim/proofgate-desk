// Pure deterministic verification kernel for ProofGate Desk.
// Zero DOM dependencies: runs identically in the page, in bridge/action-bridge.html, and in Node tests.

export const LEAN_REPO_URL = "https://github.com/zuhalsicim/sql-rewrite-scorecard/blob/main/SqlScorecard/Rules.lean";
export const PRECISION_REPO_URL = "https://github.com/zuhalsicim/when-tests-pass";

export const SQL_RULE_CATALOG = [
  {
    id: "rule01_not_in",
    title: "Rule 1: NOT IN to NOT EXISTS",
    originalTemplate: "SELECT x FROM l WHERE x NOT IN (SELECT y FROM r)",
    rewrittenTemplate: "SELECT x FROM l WHERE NOT EXISTS (SELECT 1 FROM r WHERE r.y = l.x)",
    summary: "Drops every row when the subquery returns NULL, or drops outer NULL rows unless guarded.",
  },
  {
    id: "rule02_count",
    title: "Rule 2: COUNT(*) to COUNT(col)",
    originalTemplate: "SELECT COUNT(*) FROM t",
    rewrittenTemplate: "SELECT COUNT(col) FROM t",
    summary: "COUNT(col) skips NULLs while COUNT(*) counts every row.",
  },
  {
    id: "rule03_neq",
    title: "Rule 3: x <> c to NOT (x = c)",
    originalTemplate: "SELECT x FROM t WHERE x <> 5",
    rewrittenTemplate: "SELECT x FROM t WHERE NOT (x = 5)",
    summary: "Always sound in Kleene three-valued logic, even with NULL operands.",
  },
  {
    id: "rule04_tautology",
    title: "Rule 4: x = c OR x <> c to TRUE",
    originalTemplate: "SELECT x FROM t WHERE x = 5 OR x <> 5",
    rewrittenTemplate: "SELECT x FROM t WHERE TRUE",
    summary: "Fails when x can be NULL because NULL = 5 OR NULL <> 5 evaluates to UNKNOWN.",
  },
  {
    id: "rule05_left_join_pushdown",
    title: "Rule 5: LEFT JOIN WHERE r.val = c pushdown into ON",
    originalTemplate: "SELECT l.id, r.val FROM l LEFT JOIN r ON l.k = r.k WHERE r.val = 99",
    rewrittenTemplate: "SELECT l.id, r.val FROM l LEFT JOIN r ON l.k = r.k AND r.val = 99",
    summary: "Pushing a right-side predicate into ON preserves unmatched NULL-padded left rows.",
  },
  {
    id: "rule11_except_not_exists",
    title: "Rule 11: EXCEPT to DISTINCT + NOT EXISTS",
    originalTemplate: "SELECT x FROM r EXCEPT SELECT y FROM s",
    rewrittenTemplate: "SELECT DISTINCT x FROM r WHERE NOT EXISTS (SELECT 1 FROM s WHERE s.y = r.x)",
    summary: "EXCEPT matches NULL with NULL, whereas s.y = r.x evaluates to UNKNOWN on NULL.",
  },
];

export const FLOAT32_PRESETS = [
  {
    id: "climate_kelvin",
    label: "Climate stencil (288.15 K + 1e-5 K)",
    base: 288.15,
    delta: 1e-5,
    note: "From mixed-precision-stencils: tiny temperature updates vanish against 288.15 K in float32.",
  },
  {
    id: "ct_hounsfield",
    label: "3D CT Hounsfield (-1024 HU + 3e-5 HU)",
    base: -1024,
    delta: 3e-5,
    note: "CT volume air baseline at -1024 HU loses small gradient steps below half-ULP.",
  },
  {
    id: "timestamp_ms",
    label: "Epoch seconds (1e7 s + 0.25 s)",
    base: 10000000,
    delta: 0.25,
    note: "Large offset destroys sub-second float32 resolution (ULP = 1.0 at 1e7).",
  },
  {
    id: "perturbation_safe",
    label: "Perturbation form (0.0 + 1e-5 K)",
    base: 0.0,
    delta: 1e-5,
    note: "Storing temperature anomaly around T0 keeps all 24 mantissa bits intact.",
  },
];

// Kleene three-valued logic helpers matching SqlScorecard/ThreeValued.lean
function kNot(v) {
  if (v === "t") return "f";
  if (v === "f") return "t";
  return "u";
}
function kAnd(a, b) {
  if (a === "f" || b === "f") return "f";
  if (a === "t" && b === "t") return "t";
  return "u";
}
function kOr(a, b) {
  if (a === "t" || b === "t") return "t";
  if (a === "f" && b === "f") return "f";
  return "u";
}
function sqlEq(a, b) {
  if (a === null || b === null) return "u";
  return a === b ? "t" : "f";
}
function sqlIn(x, ys) {
  let acc = "f";
  for (const y of ys) {
    acc = kOr(acc, sqlEq(x, y));
  }
  return acc;
}
function sqlNotExists(x, ys) {
  return ys.some((y) => sqlEq(x, y) === "t") ? "f" : "t";
}
function sqlNotInGuarded(x, ys) {
  const isNotNull = x === null ? "f" : "t";
  return kNot(kAnd(sqlIn(x, ys), isNotNull));
}

export function auditSqlRewrite(input) {
  const ruleId = String(input?.ruleId || "");
  const rule = SQL_RULE_CATALOG.find((r) => r.id === ruleId);
  if (!rule) {
    return {
      ok: false,
      field: "ruleId",
      reason: `Unknown SQL rewrite rule "${ruleId}". Pick one of: ${SQL_RULE_CATALOG.map((r) => r.id).join(", ")}.`,
    };
  }
  const outerNullable = Boolean(input?.outerNullable);
  const innerNullable = Boolean(input?.innerNullable);
  const outerGuarded = Boolean(input?.outerGuarded);
  const checkNotNull = Boolean(input?.checkNotNull);

  if (ruleId === "rule01_not_in") {
    const xs = outerNullable ? [1, 2, 3, null] : [1, 2, 3];
    const ys = innerNullable ? [2, null] : [2];
    const origRows = xs.filter((x) =>
      (outerGuarded ? sqlNotInGuarded(x, ys) : kNot(sqlIn(x, ys))) === "t"
    );
    const rewRows = xs.filter((x) => sqlNotExists(x, ys) === "t");
    const diverges = JSON.stringify(origRows) !== JSON.stringify(rewRows);

    let theorem = "rule01_sound_not_null";
    let explanation = "Both outer and subquery columns are NOT NULL; NOT IN and NOT EXISTS return identical rows.";
    if (outerGuarded && !innerNullable) {
      theorem = "rule01_sound_guarded";
      explanation = "The Django-style guard NOT (x IN (...) AND x IS NOT NULL) makes NULL outer rows evaluate to TRUE, matching NOT EXISTS whenever the subquery column is NOT NULL.";
    } else if (outerGuarded && innerNullable) {
      theorem = "rule01_unsound_guarded_nullable";
      explanation = "Even with the outer guard, a NULL in the subquery column turns x IN (...) into UNKNOWN for non-NULL rows, dropping rows 1 and 3.";
    } else if (innerNullable) {
      theorem = "rule01_unsound_nullable";
      explanation = "A single NULL in the subquery makes NOT IN evaluate to UNKNOWN for every non-matching row, returning zero rows while NOT EXISTS keeps 1 and 3.";
    } else if (outerNullable) {
      theorem = "rule01_unsound_outer_null";
      explanation = "Outer NULL evaluates to UNKNOWN under NOT IN (dropped) but TRUE under NOT EXISTS (kept).";
    }

    const pgNote = checkNotNull && !innerNullable
      ? "PostgreSQL 19 note: CHECK (col IS NOT NULL) guarantees non-null data logically, but PostgreSQL 19's NOT IN anti-join planner currently requires an explicit NOT NULL constraint (217 GitLab FKs hit this)."
      : null;

    return {
      ok: true,
      ruleId,
      ruleTitle: rule.title,
      verdict: diverges ? "UNSOUND" : "SOUND",
      leanTheorem: `SqlScorecard.${theorem}`,
      leanSource: `${LEAN_REPO_URL}#L1`,
      assumptions: { outerNullable, innerNullable, outerGuarded, checkNotNull },
      originalQuery: outerGuarded
        ? "SELECT x FROM l WHERE NOT (x IN (SELECT y FROM r) AND x IS NOT NULL)"
        : rule.originalTemplate,
      rewrittenQuery: rule.rewrittenTemplate,
      sampleInput: { leftX: xs, rightY: ys },
      originalRows: origRows,
      rewrittenRows: rewRows,
      explanation,
      pgNote,
    };
  }

  if (ruleId === "rule02_count") {
    const rows = outerNullable ? [1, null, 3] : [1, 2, 3];
    const origCount = rows.length;
    const rewCount = rows.filter((v) => v !== null).length;
    const diverges = origCount !== rewCount;
    return {
      ok: true,
      ruleId,
      ruleTitle: rule.title,
      verdict: diverges ? "UNSOUND" : "SOUND",
      leanTheorem: diverges ? "SqlScorecard.rule02_unsound_nullable" : "SqlScorecard.rule02_sound_not_null",
      leanSource: `${LEAN_REPO_URL}#L1`,
      assumptions: { outerNullable },
      originalQuery: rule.originalTemplate,
      rewrittenQuery: rule.rewrittenTemplate,
      sampleInput: { col: rows },
      originalRows: [origCount],
      rewrittenRows: [rewCount],
      explanation: diverges
        ? "COUNT(*) counts all 3 rows including NULL, whereas COUNT(col) skips NULL and returns 2."
        : "Column is NOT NULL, so COUNT(*) and COUNT(col) are provably equal on every table.",
      pgNote: null,
    };
  }

  if (ruleId === "rule03_neq") {
    const xs = outerNullable ? [5, 7, null] : [5, 7];
    const origRows = xs.filter((x) => (x === null ? "u" : (x !== 5 ? "t" : "f")) === "t");
    const rewRows = xs.filter((x) => kNot(sqlEq(x, 5)) === "t");
    return {
      ok: true,
      ruleId,
      ruleTitle: rule.title,
      verdict: "SOUND",
      leanTheorem: "SqlScorecard.rule03_sound_always",
      leanSource: `${LEAN_REPO_URL}#L1`,
      assumptions: { outerNullable },
      originalQuery: rule.originalTemplate,
      rewrittenQuery: rule.rewrittenTemplate,
      sampleInput: { x: xs, c: 5 },
      originalRows: origRows,
      rewrittenRows: rewRows,
      explanation: "In Kleene three-valued logic, x <> c equals NOT (x = c) for all combinations including NULL.",
      pgNote: null,
    };
  }

  if (ruleId === "rule04_tautology") {
    const xs = outerNullable ? [5, 7, null] : [5, 7];
    const origRows = xs.filter((x) => kOr(sqlEq(x, 5), kNot(sqlEq(x, 5))) === "t");
    const rewRows = [...xs];
    const diverges = JSON.stringify(origRows) !== JSON.stringify(rewRows);
    return {
      ok: true,
      ruleId,
      ruleTitle: rule.title,
      verdict: diverges ? "UNSOUND" : "SOUND",
      leanTheorem: diverges ? "SqlScorecard.rule04_unsound_nullable" : "SqlScorecard.rule04_sound_not_null",
      leanSource: `${LEAN_REPO_URL}#L1`,
      assumptions: { outerNullable },
      originalQuery: rule.originalTemplate,
      rewrittenQuery: rule.rewrittenTemplate,
      sampleInput: { x: xs, c: 5 },
      originalRows: origRows,
      rewrittenRows: rewRows,
      explanation: diverges
        ? "When x is NULL, NULL = 5 OR NULL <> 5 evaluates to UNKNOWN (dropped by WHERE), whereas TRUE keeps the NULL row."
        : "With NOT NULL operands, excluded middle holds and the predicate simplifies to TRUE.",
      pgNote: null,
    };
  }

  if (ruleId === "rule05_left_join_pushdown") {
    const left = [{ id: 1, key: 10 }, { id: 2, key: 20 }];
    const right = innerNullable ? [{ key: 10, val: 99 }] : [{ key: 10, val: 99 }, { key: 20, val: 99 }];
    const origRows = left
      .flatMap((l) => {
        const matches = right.filter((r) => r.key === l.key);
        return matches.length ? matches.map((r) => ({ id: l.id, val: r.val })) : [{ id: l.id, val: null }];
      })
      .filter((row) => row.val === 99);
    const rewRows = left.flatMap((l) => {
      const matches = right.filter((r) => r.key === l.key && r.val === 99);
      return matches.length ? matches.map((r) => ({ id: l.id, val: r.val })) : [{ id: l.id, val: null }];
    });
    const diverges = JSON.stringify(origRows) !== JSON.stringify(rewRows);
    return {
      ok: true,
      ruleId,
      ruleTitle: rule.title,
      verdict: diverges ? "UNSOUND" : "SOUND",
      leanTheorem: diverges ? "SqlScorecard.rule05_unsound_outer_join" : "SqlScorecard.rule05_sound_when_total",
      leanSource: `${LEAN_REPO_URL}#L1`,
      assumptions: { unmatchedLeftRowPossible: innerNullable },
      originalQuery: rule.originalTemplate,
      rewrittenQuery: rule.rewrittenTemplate,
      sampleInput: { left, right },
      originalRows: origRows,
      rewrittenRows: rewRows,
      explanation: diverges
        ? "WHERE r.val = 99 removes NULL-padded unmatched left rows (id=2), whereas pushing into ON retains (id=2, val=NULL)."
        : "Every left key matches a right row with val=99 (total join), so no unmatched left row exists.",
      pgNote: null,
    };
  }

  // rule11_except_not_exists
  const rRows = outerNullable ? [1, 2, null] : [1, 2];
  const sRows = innerNullable ? [2, null] : [2];
  const distinct = (arr) => {
    const seen = [];
    for (const v of arr) {
      if (!seen.some((u) => u === v)) seen.push(v);
    }
    return seen;
  };
  const origRows = distinct(rRows).filter((x) => !sRows.some((y) => y === x));
  const rewRows = distinct(rRows).filter((x) => sqlNotExists(x, sRows) === "t");
  const diverges = JSON.stringify(origRows) !== JSON.stringify(rewRows);
  return {
    ok: true,
    ruleId,
    ruleTitle: rule.title,
    verdict: diverges ? "UNSOUND" : "SOUND",
    leanTheorem: diverges ? "SqlScorecard.rule11_except_unsound_nullable" : "SqlScorecard.rule11_except_sound_not_null",
    leanSource: `${LEAN_REPO_URL}#L1`,
    assumptions: { outerNullable, innerNullable },
    originalQuery: rule.originalTemplate,
    rewrittenQuery: rule.rewrittenTemplate,
    sampleInput: { rX: rRows, sY: sRows },
    originalRows: origRows,
    rewrittenRows: rewRows,
    explanation: diverges
      ? "EXCEPT treats NULL as equal to NULL and removes it, while NOT EXISTS uses s.y = r.x (UNKNOWN on NULL) and wrongly keeps NULL."
      : "When both columns are NOT NULL, EXCEPT and DISTINCT + NOT EXISTS produce the same distinct set of rows.",
    pgNote: null,
  };
}

function float32Bits(val) {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, val, false);
  const u32 = view.getUint32(0, false);
  return u32.toString(2).padStart(32, "0");
}

function float32Ulp(val) {
  const f = Math.fround(val);
  if (!Number.isFinite(f)) return NaN;
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, Math.abs(f), false);
  const u = view.getUint32(0, false);
  view.setUint32(0, u + 1, false);
  const next = view.getFloat32(0, false);
  return next - Math.abs(f);
}

export function auditFloat32Step(input) {
  const base = Number(input?.base);
  const delta = Number(input?.delta);
  if (!Number.isFinite(base)) {
    return { ok: false, field: "base", reason: "base must be a finite number." };
  }
  if (!Number.isFinite(delta) || delta === 0) {
    return { ok: false, field: "delta", reason: "delta must be a non-zero finite number." };
  }

  const baseF32 = Math.fround(base);
  const deltaF32 = Math.fround(delta);
  const sumF32 = Math.fround(baseF32 + deltaF32);
  const sumF64 = base + delta;
  const appliedDeltaF32 = sumF32 - baseF32;
  const relativeUpdateLossPct = Number(
    Math.min(100, (Math.abs(appliedDeltaF32 - delta) / Math.abs(delta)) * 100).toFixed(4)
  );
  const ulp = float32Ulp(baseF32);
  const ratio = ulp > 0 ? Math.abs(delta) / ulp : Infinity;
  const extinguishedBits = baseF32 === 0
    ? 0
    : Math.max(0, Math.min(24, Math.ceil(Math.max(0, Math.log2(Math.abs(baseF32) / Math.abs(delta))))));
  const survivingBits = 24 - extinguishedBits;

  let verdict = "SOUND";
  let recommendation = "Float32 preserves enough mantissa bits for this step.";
  if (appliedDeltaF32 === 0) {
    verdict = "EXTINCTION";
    recommendation = "100% of the update is silently dropped in float32 (|delta| < 0.5 ULP). Store perturbation around the baseline or use compensated summation / float64 accumulation.";
  } else if (relativeUpdateLossPct >= 5 || survivingBits <= 6) {
    verdict = "CAUTION";
    recommendation = "Severe mantissa truncation detected. Switch accumulator to float64 or reformulate state as anomaly (delta from baseline).";
  }

  const bits = float32Bits(baseF32);
  return {
    ok: true,
    verdict,
    base,
    delta,
    baseF32,
    deltaF32,
    sumF32,
    sumF64,
    appliedDeltaF32,
    relativeUpdateLossPct,
    ulpAtBase: Number(ulp.toPrecision(6)),
    deltaOverUlp: Number(ratio.toPrecision(6)),
    survivingMantissaBits: survivingBits,
    extinguishedMantissaBits: extinguishedBits,
    ieee754Bits: {
      sign: bits.slice(0, 1),
      exponent: bits.slice(1, 9),
      mantissa: bits.slice(9, 32),
    },
    recommendation,
    reference: PRECISION_REPO_URL,
  };
}

export async function computeSha256Hex(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
