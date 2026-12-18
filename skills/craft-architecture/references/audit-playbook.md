# Architecture Entropy Audit Playbook

Reference checklist for `craft-architecture` full-codebase overhauls and mechanical guard ratcheting.

## 1. Twelve-Area Inspection Map

Inspect only areas present in the repository:

1. **UI Components & Design Tokens** — Duplicate primitives, scattered raw colors/spacings, inconsistent variants.
2. **Domain Models & Business Rules** — Same business calculation or validation duplicated across UI, API, and jobs.
3. **API & Data Contracts** — Drifting request/response types, ad-hoc DTO mappers, redundant adapters.
4. **State Management & Data Flow** — Duplicated derived state, competing stores for the same entity, prop-drilling pass-throughs.
5. **Data Access & Caching** — Scattered raw queries, inconsistent cache invalidation, leaky ORM internals.
6. **Configuration & Env Vars** — `process.env` reads scattered across business logic instead of one validated config boundary.
7. **Error Handling & Retries** — Swallowed `try/catch` blocks, fake default returns, inconsistent error shapes.
8. **Logging & Observability** — Ad-hoc `console.log` mixed with structured loggers, missing context IDs.
9. **Auth & Trust Boundaries** — Permission checks duplicated inconsistently or missing at entry boundaries.
10. **Module Boundaries & Naming** — Circular imports, deep `../../../` cross-layer reach-ins, `v2`/`legacy`/`old` ghosts.
11. **Shared Utilities & Infra** — Multiple copies of date/format/fetch helpers doing slightly different things.
12. **Tests, Build & Tooling** — Slow/flaky heavy-mock tests, dead scripts, duplicated build configs.

## 2. Batch Closeout Checklist

A refactoring batch is **NOT complete** until every box holds:
- [ ] All real callers migrated to the canonical implementation
- [ ] Replaced legacy/parallel implementation deleted (not commented out or left "just in case")
- [ ] Every retained or new abstraction passes the **Deletion Test**
- [ ] Relevant build, typecheck, and behavioral tests pass
- [ ] `scan-entropy.mjs --gates` (and `--baseline` if ratcheted) confirms targeted entropy or paper-gate metrics dropped without introducing new/swapped debt
- [ ] A mechanical guard (type, lint/import rule, tightened ratchet baseline, or focused contract test) prevents reintroducing the same drift where feasible — and every newly added guard passed a **Negative-Control red check** (deliberately broken → verified red → reverted)
- [ ] Agent-facing prose/rules touched by this change passed `--prose` 3-way triage (delete code restatements; compile enforceable rules to gates and delete prose; keep only terse irreducible judgment)

## 3. Incremental Ratchet Workflow (Legacy Codebases)

When a repository has too much legacy debt to zero out in one sitting, lock the floor before refactoring:
1. **Freeze baseline**: `node <skill-dir>/scripts/scan-entropy.mjs . --write-baseline .craft/entropy-baseline.json`
2. **Gate every PR / batch**: `node <skill-dir>/scripts/scan-entropy.mjs . --baseline .craft/entropy-baseline.json`
   - Exit `0`: no confirmed new or worsened debt (`ratchet.status === "pass"` — line-number shifts do not false-fail; note `pass` may still include `indeterminate` items where a check became dynamically wrapped/opaque).
   - Exit `2`: new, worsened, or swapped debt detected (full report still printed for inspection). Standalone `--gates` without `--baseline` is report-only and does not exit `2`.
   - Exit `1`: invalid CLI args, unreadable/corrupt baseline or `package.json`, or mismatched `--large-file-lines` threshold.
3. **Tighten after payoff**: Re-run `--write-baseline .craft/entropy-baseline.json` after each clean batch. It atomically lowers the baseline only when there are zero regressions and preserves `indeterminate` gate entries (including across config renames within the same package & tool) so debt cannot be silently washed out. Note: static `wired` verifies in-repo call chains and exit-status propagation only, not tool installation, rule effectiveness, or branch-protection settings.

## 4. Before / After Report Template

```markdown
### Architecture Entropy Report
- **Mode**: Targeted Cleanup | Module Decoupling | Worktree Overhaul
- **Entropy Scanner Delta**:
  - Large files (>400 LOC): X -> Y
  - Circular dependency cycles: X -> Y
  - Parallel suffix clusters: X -> Y
  - Deep relative imports (`>=3` levels): X -> Y
  - Paper / soft-masked gates: X -> Y
  - Prose context tax (`--prose`, when audited): X B -> Y B (duplicate rules: A, bloated AGENTS: B)
- **Ratchet Baseline**: `<none | frozen / tightened (.craft/entropy-baseline.json): N resolved, M improved>`
- **Canonical Consolidations & Deletions**:
  1. <Consolidated X & Y into Z; migrated N callers; deleted old path>
- **New Mechanical Guards**:
  - <Type constraint / lint rule / CI gate / guard test added>
- **Verification**: <exact commands & pass/fail>
- **Needs Decision**: <any deferred breaking/product choices, or "None">
```
