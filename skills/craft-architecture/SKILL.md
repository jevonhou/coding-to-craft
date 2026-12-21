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
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --gates

# Prose context-tax inventory (add --prose-budget-bytes <N> to exit 2 when agent-facing rules/skills/specs exceed budget)
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --prose

# Multi-stage / /swarm milestone gate (always build the import graph from <repo-root>, filter violations to changes since <git-ref>;
# exits 2 on touched circular dependencies or unexempted >800-line source/style files — 500 lines is a cohesion-check signal only, and genuinely cohesive single-responsibility >800-line files may declare a top-of-file `craft-exempt: large-file (<reason>)` comment for transparent review rather than line-golfing or artificial splitting)
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --fail-on-threshold --changed-since <base-ref> --large-file-lines 800 --max-style-lines 800
```

Optional mechanical ratchet workflow (run from `<target-path>`, or pass a path inside the target repo — relative baseline paths resolve from `cwd`):
```bash
# 1. Freeze legacy debt (or tighten an existing baseline when clean; refuses overwrite on regression)
node <this-skill-dir>/scripts/scan-entropy.mjs . --write-baseline .craft/entropy-baseline.json

# 2. Enforce in CI / pre-commit (exit 0 = no confirmed regression [may still contain indeterminate items], exit 2 = new/worsened debt with full report, exit 1 = error)
node <this-skill-dir>/scripts/scan-entropy.mjs . --baseline .craft/entropy-baseline.json
```

Inspect its factual signals:
- **Large source & style files** exceeding line thresholds (`--large-file-lines` default `400`, `--max-style-lines` default `500` for `.css`/`.scss`/`.less`; `--fail-on-threshold` size rules exempt tests, `.d.ts`, `@generated` files, and explicit leading-comment `craft-exempt: large-file (<reason>)` directives in lines 1–5 for genuinely cohesive single-responsibility modules — while keeping supported JS/TS/Vue/Svelte modules in the import graph, keeping handwritten exempt files in `directoryTotals` and `compressedLines`, and leaving v1 `--baseline` ratchets unchanged)
- **Directory line totals (`directoryTotals`)**: Top directories by combined non-test source + style lines — exposes horizontal bloat ("split into 40 small files" evasion)
- **Static circular dependencies** (exact import cycles built from the stable repository root; baseline ratchets full Tarjan SCC cycle edges without truncation; note static scanning resolves relative imports only — rely on project lint/type tools for path-alias cycles)
- **Compressed-lines advisory (`compressedLines`)**: Advisory signal (does not auto-fail CI) flagging non-minified code files near the size ceiling that exhibit dense multi-statement `;` or abnormal long-code lines — pair with project formatters (Biome/Prettier) to catch line-golfing evasion
- **Parallel-suffix clusters** (`foo.ts` alongside `fooV2.ts`, `foo-legacy.ts`, `foo-old.ts`, `foo-new.ts`)
- **Duplicate utility basenames** scattered across sibling directories
- **Unreferenced module candidates** (zero static incoming edges — advisory only; verify dynamic imports/entrypoints before deletion)
- **Deep relative imports** (`../../../` cross-layer reach-ins)
- **Paper linters & soft-masked gates** (`--gates`, auto-enabled with `--baseline`): statically traces `.github/workflows` → `package.json` / `Makefile` → `*.sh` call chains for ESLint, Biome, Oxlint, TypeScript, Ruff, Mypy, Pyright, golangci-lint, and Clippy to flag `unwired` configs and `soft-masked` checks (`continue-on-error: true`, `|| true`, `|| :`, non-`errexit` masked commands, `&&`-exempt masked failures, `.IGNORE`, `--exit-zero`). Dynamic or unmodeled wrappers are reported conservatively as `unknown` (and retained as `indeterminate` on ratchet tightening). Note: `wired` verifies static command wiring and exit-status propagation within repository files only — it does not prove tool installation, rule quality, PR trigger coverage, or branch-protection settings.
- **Prose context tax** (`--prose`, optional blocking `--prose-budget-bytes <N>`): inventories agent-facing `rule`, `skill`, and `spec` files with exact raw byte counts (excluding `fixtures/` / `testdata/`), flagging `bloated-agents` (`AGENTS.md` > 200 lines) and competing same-scope `duplicate-rule` files while deduplicating in-repo symlink pointers and reporting unresolved links.

---

## 3. Clean-Slate North Star & 6 Engineering Invariants

Start by asking: *If we designed this system from scratch today knowing every real requirement and constraint, what is the simplest clean shape?* Then converge toward it incrementally:

1. **Single Authoritative Source**: Each business rule, schema, config, state owner, and design token has one canonical home.
2. **One Canonical Implementation**: One standard implementation per semantic responsibility. Retire temporary patches, parallel paths, and dead compatibility shims (keep compatibility only where real callers or external contracts require it).
3. **Deep Modules (YAGNI Entry, Deep Shape)**: Hide complexity inside cohesive modules behind small, stable interfaces. Collapse shallow pass-through wrappers and speculative one-off abstractions; promote a dedicated safe-primitive entry only for real reuse, trust boundaries, or an error-prone primitive that has **appeared at least twice (2+ total incidents)**.
4. **Directional Boundaries**: Enforce clear ownership and one-way dependencies; eliminate circular imports, cross-layer reach-ins, and implicit shared mutable state.
5. **Deletion-First Migration**: Every batch that introduces a canonical path MUST migrate all real callers and **delete the replaced code in the same batch**. Never leave old and new implementations coexisting.
6. **Machine-Enforced Guards (Ratchet Ladder & Negative-Control)**: Lock cleaned boundaries in priority order:
   - *(1) Mechanical check* (types, lint/import-boundary rule, or 1 focused contract/guard test with an actionable error message; escalate recurring boundary/parser/state-machine defects to property or input-space tests)
   - *(2) Structural constraint* (make invalid usage impossible to compile/import)
   - *(3) Prose rule* only when mechanical enforcement is impossible.
   - **Negative-Control Proof**: Whenever you add a new lint rule, architecture gate, or regression guard, deliberately violate it once to verify it fails **red** with the expected signal, then revert — never ship an unproven green guard.
   - **Prose-to-Code Triage**: Audit docs/rules with `--prose` and prune ruthlessly: *Restates code/types → delete*; *Mechanically enforceable → compile into (1)/(2), verify red, then delete prose*; *Irreducible judgment → keep terse*.

### Mandatory Filter — The Deletion Test
> Before creating or retaining any wrapper, service layer, or helper abstraction, ask: **If we delete this layer, does complexity vanish, or does it leak into callers?** Keep only layers that genuinely absorb complexity.

### Milestone Gate & Delete-First Stop Line *(Single Source of Truth)*
Split by **mixed responsibilities**, never to appease a raw line count. Use two-tier sizing as a **cohesion signal**, not a line-golfing target: **400–500 lines** is a review-trigger signal (inspect whether the file mixes unrelated concerns; leave cohesive single-responsibility files intact at 520 or 650 lines without compressing `if/else` into nested ternaries, deleting helpful comments, or chopping out shallow `helpers` fragments), while **800 lines** (plus zero-tolerance touched circular dependencies) is the default milestone gate ceiling — and if a file is genuinely single-responsibility and more readable intact past 800 lines (e.g., an 810-line protocol parser, state machine, or design-token sheet), add an auditable leading comment (`craft-exempt: large-file (<concise cohesion reason>)` in the language's native leading comment syntax — e.g., `//`, `/* ... */`, `#`, or `<!-- ... -->` — within the first 5 lines before any code) so `--fail-on-threshold` size rules pass transparently while remaining visible to reviewers (cycles are never exempted, v1 `--baseline` ratchets still track all managed source files, and `--changed-since` still grants non-growth credit to previously non-exempt oversized files).

```bash
# Canonical milestone hard gate (always build the import graph from <repo-root>)
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --fail-on-threshold --changed-since <base-ref> --large-file-lines 800 --max-style-lines 800
```

In legacy repos with a v1 `.craft/entropy-baseline.json` (which records `largeFileLines: 400` and excludes CSS), run the baseline check and the incremental hard gate as **two separate commands** and require both to pass:
```bash
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --baseline .craft/entropy-baseline.json
node <this-skill-dir>/scripts/scan-entropy.mjs <repo-root> --fail-on-threshold --changed-since <base-ref> --large-file-lines 800 --max-style-lines 800
```

**Trigger a Delete-First Stop Line immediately** when any of these three conditions occur:
1. The user explicitly rejects the current UI/UX or visual direction (e.g., *"太工程味 / 重做 / 绝对不行"*);
2. A target module is above `800` source/style lines with mixed responsibilities (unexempted) or above `500` lines with tangled multi-branch state/CSS;
3. You are about to layer a **2nd structural rework patch** onto an already oversized file for the same feature/refactor.

**Required action on trigger** *(stop patching — do not blindly wipe verified contracts)*:
1. Halt incremental patching/reskinning on the bloated shell immediately.
2. Identify the exact rejected layer (e.g., view/CSS shell vs. underlying domain/data contract) and the behaviors that must stay intact.
3. Compare total complexity and regression risk across **(a) replace view/module from a clean slate**, **(b) targeted structural split**, or **(c) localized fix**, then align with the user when scope/direction changes require authorization.
4. Execute the lowest-complexity option and delete all superseded files, styles, and dead branches in the same batch.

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
