---
name: craft-architecture
description: >-
  Systematically reduce codebase entropy, eliminate duplicate or parallel implementations,
  decouple tangled modules, and lock clean architectural boundaries with automated checks.
  Triggers on explicit refactoring requests (architecture cleanup, entropy reduction,
  deduplicate codebase, module decoupling, tech debt cleanup, paper linter audit, debt ratchet,
  "架构降熵", "清屎山", "重构治理", "规范化归一", "纸面门禁", "债务基线") OR everyday
  engineering friction complaints ("代码太乱了", "项目越写越乱", "改一个地方要动一堆文件",
  "改点东西好费劲", "重复逻辑太多", "新旧两套并存", "文件太大不好维护", "循环依赖",
  "整理干净", "大扫除", "spaghetti code", "getting messy", "too many duplicate implementations").
  Runs a zero-dependency entropy, paper-linter, and debt-ratchet scanner first and scales from
  a targeted module cleanup to an isolated worktree overhaul.
---

# Craft Architecture (`craft-architecture`)

Evolve a messy, fast-grown codebase into a clean, cohesive, easy-to-navigate engineering system through safe, incremental, fully verified batches — preserving all real behavior and external contracts.

Grounded in *A Philosophy of Software Design* (Deep Modules), Strangler Fig incremental migration, and mechanical regression ratchets.

## 1. Three-Tier Safety Ladder

Scale scope strictly to what the user requested:

1. **Targeted Cleanup** (user cites a specific messy module, duplicate helper, or painful edit path):
   - Scope strictly to that module, its real callers, and its direct parallel implementations. Do not shuffle unrelated directories.
2. **Module Decoupling** (a subsystem has circular dependencies, shared mutable state, or leaked boundaries):
   - Establish clean interfaces, migrate all callers inside that boundary, delete superseded paths, and add a focused guard check.
3. **Full-Codebase Overhaul** (user requests whole-repo entropy cleanup, pre-scale cleanup, or an autonomous multi-round goal):
   - Always run in an **isolated `git worktree` / branch** so the main working tree is never left half-migrated.
   - Build the architecture map and prioritized backlog first, then execute closed-loop batches from highest value / lowest risk downward.

**Anti-Churn & Authorization Guardrails:**
- **Never** do cosmetic directory moves, speculative abstractions, readability-hurting line golfing, or forced merging of genuinely distinct domain concepts.
- Respect repository commit policies: do **not** auto-commit, push, or merge unless the user explicitly authorized checkpoint commits on an isolated refactoring branch.

---

## 2. Objective Entropy Pre-Scan (Run First)

Before proposing refactors, run the bundled zero-dependency scanner to ground the plan in real numbers:

```bash
# Read-only report mode (always exits 0 on valid targets; prints unwired/soft-masked findings without failing CI)
node <this-skill-dir>/scripts/scan-entropy.mjs <target-path> --gates
```

Optional mechanical ratchet workflow (run from `<target-path>`, or pass a path inside the target repo — relative baseline paths resolve from `cwd`):
```bash
# 1. Freeze legacy debt (or tighten an existing baseline when clean; refuses overwrite on regression)
node <this-skill-dir>/scripts/scan-entropy.mjs . --write-baseline .craft/entropy-baseline.json

# 2. Enforce in CI / pre-commit (exit 0 = no confirmed regression [may still contain indeterminate items], exit 2 = new/worsened debt with full report, exit 1 = error)
node <this-skill-dir>/scripts/scan-entropy.mjs . --baseline .craft/entropy-baseline.json
```

Inspect its factual signals:
- **Large files** exceeding line thresholds (candidate god-modules)
- **Static circular dependencies** (exact import cycles; baseline ratchets full Tarjan SCC cycle edges without truncation)
- **Parallel-suffix clusters** (`foo.ts` alongside `fooV2.ts`, `foo-legacy.ts`, `foo-old.ts`, `foo-new.ts`)
- **Duplicate utility basenames** scattered across sibling directories
- **Unreferenced module candidates** (zero static incoming edges — advisory only; verify dynamic imports/entrypoints before deletion)
- **Deep relative imports** (`../../../` cross-layer reach-ins)
- **Paper linters & soft-masked gates** (`--gates`, auto-enabled with `--baseline`): statically traces `.github/workflows` → `package.json` / `Makefile` → `*.sh` call chains for ESLint, Biome, Oxlint, TypeScript, Ruff, Mypy, Pyright, golangci-lint, and Clippy to flag `unwired` configs and `soft-masked` checks (`continue-on-error: true`, `|| true`, `|| :`, non-`errexit` masked commands, `&&`-exempt masked failures, `.IGNORE`, `--exit-zero`). Dynamic or unmodeled wrappers are reported conservatively as `unknown` (and retained as `indeterminate` on ratchet tightening). Note: `wired` verifies static command wiring and exit-status propagation within repository files only — it does not prove tool installation, rule quality, PR trigger coverage, or branch-protection settings.

---

## 3. Clean-Slate North Star & 6 Engineering Invariants

Start by asking: *If we designed this system from scratch today knowing every real requirement and constraint, what is the simplest clean shape?* Then converge toward it incrementally:

1. **Single Authoritative Source**: Each business rule, schema, config, state owner, and design token has one canonical home.
2. **One Canonical Implementation**: One standard implementation per semantic responsibility. Retire temporary patches, parallel paths, and dead compatibility shims (keep compatibility only where real callers or external contracts require it).
3. **Deep Modules**: Hide complexity inside cohesive modules behind small, stable interfaces. Collapse shallow pass-through wrappers and leaky abstractions.
4. **Directional Boundaries**: Enforce clear ownership and one-way dependencies; eliminate circular imports, cross-layer reach-ins, and implicit shared mutable state.
5. **Deletion-First Migration**: Every batch that introduces a canonical path MUST migrate all real callers and **delete the replaced code in the same batch**. Never leave old and new implementations coexisting.
6. **Machine-Enforced Guards (Ratchet Ladder)**: Lock cleaned boundaries in priority order:
   - *(1) Mechanical check* (types, lint/import-boundary rule, or 1 focused contract/guard test with an actionable error message)
   - *(2) Structural constraint* (make invalid usage impossible to compile/import)
   - *(3) Prose rule* only when mechanical enforcement is impossible — and delete obsolete prose rules once automated checks guard them.

### Mandatory Filter — The Deletion Test
> Before creating or retaining any wrapper, service layer, or helper abstraction, ask: **If we delete this layer, does complexity vanish, or does it leak into callers?** Keep only layers that genuinely absorb complexity.

---

## 4. Closed-Loop Execution Workflow

For detailed area checklists and guard templates, read [audit-playbook.md](./references/audit-playbook.md).

### Phase 0: Map & Prioritize (Read-Only)
1. Run `scan-entropy.mjs <target-path> --gates` and inspect real architecture, build/test commands, CI wiring, and runtime/data constraints.
2. For multi-batch or legacy-repo overhauls, freeze current debt with `--write-baseline <file>` (only when authorized to write into the repo) so every subsequent batch is verified against a line-number-free ratchet.
3. Build a concise inventory: dependency & state-ownership map, duplicate/parallel paths, paper/soft-masked gates, and a prioritized batch backlog (high value, low risk first).
4. If your environment supports independent multi-model or read-only planning, run a blind architectural pass on major overhauls before touching code.
5. Flag any item requiring product decisions or breaking external migrations as **Needs Decision** — skip and keep moving on independent safe batches.

### Phase 1: Execute Closed-Loop Batches
Every batch must complete the full loop:
1. Trace **all real callers** (code, config, scripts, docs, tests).
2. Compare options and pick the **lowest total-complexity** design (passing the Deletion Test).
3. Establish or verify a **behavior baseline** (run existing checks; add concise characterization/contract tests only where critical behavior lacks coverage).
4. **Migrate all callers + delete superseded code** in one clean batch.
5. **Verify**: Run build, typecheck, and tests (plus live UI check for frontend changes). For cross-module or high-risk batches, run an independent read-only review pass if available.
6. **Re-run `scan-entropy.mjs --gates`** (or `--baseline` / `--write-baseline` to tighten the ratchet) to confirm measured entropy decreased, wire any paper/soft-masked linters into blocking checks, and add a focused mechanical guard to prevent backsliding.

### Phase 2: Deliver Concise Report
Report: concrete structural improvements, deleted legacy/duplicate paths, before/after `scan-entropy.mjs` metrics, new mechanical guards added, exact verification commands run, and any **Needs Decision** items.
