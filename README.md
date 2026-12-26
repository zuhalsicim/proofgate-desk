# ProofGate Desk

Browser-native Open Agentic Web (MVP Profile 0.3) verification desk combining:

1. **SQL Three-Valued Logic (`NULL`) Rewrite Verification:** deterministic Kleene three-valued logic evaluator mapped directly to machine-checked Lean 4 theorems in [`sql-rewrite-scorecard`](https://github.com/zuhalsicim/sql-rewrite-scorecard/blob/main/SqlScorecard/Rules.lean) (`NOT IN` vs `NOT EXISTS`, Django guarded `NOT (x IN (...) AND x IS NOT NULL)`, PostgreSQL `CHECK (col IS NOT NULL)`, `COUNT(*)`, `LEFT JOIN` predicate pushdown, and `EXCEPT` vs `NOT EXISTS`).
2. **IEEE-754 Float32 Mantissa Extinction Auditing:** bit-exact binary32 inspection showing ULP magnitude, surviving vs extinguished mantissa bits (0 to 24), and relative update loss for large scientific baselines (`288.15 K`, `-1024 HU`, `1e7 s`).
3. **Two-Agent Neuro SAN Network (`proofgate_coordinator` + `receipt_sealer`):** runs in the visitor's browser with visitor-controlled BYOK inference; separates read/staging actions from the `irreversible` Web Crypto SHA-256 receipt seal (`expectedVersion` check + confirmation dialog + `sly_data` private ticket isolation).
4. **Callable by Any Peer Site:** `bridge/bridge-actions.js` shares three pure read-only verification actions (`get_desk_state`, `audit_sql_rewrite`, `audit_float32_step`) with `callerOrigins: ["*"]`.

## Network URL

`https://zuhalsicimkaradavut.com/proofgate-desk/proofgate_desk`

## Run & Test Locally

```bash
node --test "tests/*.test.mjs"
```

To serve locally with CORS headers (using the Open Agentic Web skill's static server):

```bash
node <agentic-web>/skills/agentify-website/scripts/serve_site.mjs . --port 8080
```

Your chat messages and the verification results the assistant reads are sent to the LLM provider you choose in AI model settings. After testing with your own key locally, delete the saved setup under Advanced settings and close the tab.

## Files

- `index.html`, `styles.css`, `js/verifier-engine.js`, `js/app.js` — zero-key deterministic workbench and shared page operations
- `site.js`, `site-actions.js` — runtime boot, confirmation dialog, and registered website actions
- `proofgate_desk.hocon`, `proofgate_desk.network.json`, `agent-manifest.json`, `links.json`, `agent-mcp.json`, `.well-known/` — Open Agentic Web network definition and discovery artifacts
- `bridge/bridge-actions.js`, `bridge/action-bridge.html`, `bridge/agent-manifest.json` — cross-origin read-only verification bridge (`callerOrigins: ["*"]`)
- `runtime/` — unmodified Open Agentic Web browser runtime
- `tests/agentified.test.mjs` — Node 22+ automated unit, scripted-agent, confirmation-dialog, and bridge test suite
