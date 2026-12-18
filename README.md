<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-en-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/hero-en-light.svg" />
    <img alt="coding-to-craft: Two zero-dependency engineering skills with static diagnostic scanners" src="./assets/hero-en-light.svg" width="100%" />
  </picture>
</p>

# coding-to-craft

English | [简体中文](./README.zh-CN.md)

**Two zero-dependency engineering skills with built-in diagnostic scanners that turn working code into craft-grade products.**

AI coding makes getting to "it works" fast — and just as fast to accumulate two predictable kinds of debt:
1. **Outside**: interfaces that feel abrupt, cluttered, or fragile (`craft-ux-motion`)
2. **Inside**: messy modules, duplicated helpers, and circular imports (`craft-architecture`)

`coding-to-craft` pairs **actionable agent skills** with **zero-dependency Node.js static scanners** so your coding agent starts from real codebase evidence instead of guesswork. Works out of the box with **Claude Code**, **Codex CLI**, **Google Antigravity**, **DeepSeek Harness**, **Cursor**, and any other agent supporting standard `SKILL.md` — with zero always-on context injection, zero background daemons, and zero external dependencies.

---

## Quick Start (10 Seconds, No Commands Needed)

Just copy this sentence and send it to your AI coding assistant (**Antigravity / Codex / Claude Code / DeepSeek Harness / Cursor, etc.**):

```text
Please install the two skills (craft-ux-motion and craft-architecture) from https://github.com/jevonhou/coding-to-craft: clone the repo to a clean local directory, link both skills into your global skills directory, and run `npm test` to verify the bundled scanners work.
```

### How to Use After Installing (Just Talk Naturally)

You never need to memorize commands or jargon — talk like a normal user and the right skill triggers automatically:

- **Fix one clunky interaction**: *"This modal jumps abruptly and feels stiff — make it feel smooth and natural."*
- **Pre-release UX & motion sweep**: *"The features are basically done — audit the whole app's UX and motion and polish it."*
- **Clean up one messy area**: *"This module is getting messy with duplicated old/new logic — clean it up."*
- **Whole-project spring cleaning**: *"This project is getting harder to change and small edits touch too many files — scan everything, list the hotspots, and clean it up step by step."*

<details>
<summary>Manual CLI installation (macOS / Linux Bash; on Windows copy <code>skills/*</code> into your agent's skills directory)</summary>

```bash
git clone https://github.com/jevonhou/coding-to-craft.git
cd coding-to-craft
npm test

# Recommended: Cross-agent project-level install (recognized by Antigravity, Codex CLI, DeepSeek Harness, Cursor)
mkdir -p /path/to/your-repo/.agents/skills
cp -R skills/craft-ux-motion skills/craft-architecture /path/to/your-repo/.agents/skills/

# Global install: Google Antigravity (~/.gemini/config/skills)
mkdir -p ~/.gemini/config/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.gemini/config/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.gemini/config/skills/craft-architecture

# Global install: Codex CLI / DeepSeek Harness (~/.agents/skills)
mkdir -p ~/.agents/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.agents/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.agents/skills/craft-architecture

# Other tool-specific global paths (if you prefer per-tool directories)
mkdir -p ~/.codex/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.codex/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.codex/skills/craft-architecture

mkdir -p ~/.claude/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.claude/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.claude/skills/craft-architecture

mkdir -p ~/.dsh/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.dsh/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.dsh/skills/craft-architecture
```

</details>

---

## What's Inside

| Skill | Focus | Bundled Zero-Dep Scanner | Everyday Triggers |
| :--- | :--- | :--- | :--- |
| **[`craft-ux-motion`](./skills/craft-ux-motion/SKILL.md)** | Clarity, interaction flow, tactile state-driven motion, and accessibility | [`scan-ux-motion.mjs`](./skills/craft-ux-motion/scripts/scan-ux-motion.mjs) | *"this jumps abruptly"*, *"feels janky"*, *"confusing UI"*, *"UX audit"*, *"突然跳一下"*, *"用着别扭"* |
| **[`craft-architecture`](./skills/craft-architecture/SKILL.md)** | Day-1 clean design, Deep Modules (YAGNI entry), Deletion Test, Negative-Control guards, and prose triage | [`scan-entropy.mjs`](./skills/craft-architecture/scripts/scan-entropy.mjs) | *"getting messy"*, *"spaghetti code"*, *"too many duplicates"*, *"项目越写越乱"*, *"清屎山"* |

### Why Not Just Another Prompt Repo?

1. **Objective Pre-Scan First**: Both skills run fast, zero-dependency local scripts (`Node >= 18.13`) before editing a single line — surfacing `transition: all`, layout-thrashing CSS transitions, missing `prefers-reduced-motion`, unlabeled icon buttons, oversized files, static & literal dynamic import cycles, `v2`/`legacy` parallel file clusters, deep `../../../` imports, **unwired/soft-masked paper linters**, and **line-number-free debt ratchet baselines** for CI.
2. **Everyday Friction Triggers**: No design or architecture jargon required. Mentioning a real annoyance automatically triggers the right workflow.
3. **Scope Tiering & Guardrails**: Automatically scales from a **Targeted Fix** (touches only the reported flow/module) to a **Full-Product Audit** (or isolated `git worktree` overhaul). Built-in root-cause guardrails stop agents from papering over slow APIs with spinners or doing cosmetic directory shuffles.
4. **Zero Injection & Tool-Agnostic**: Pure on-demand skills with scanners that are read-only by default (`--write-baseline` writes only the requested baseline file) — no global rules, no hooks, no MCP daemons, no network calls.

---

## Standalone Scanner CLI Usage

Both scanners run directly in your terminal or CI with zero `npm install`:

```bash
# Scan UI styles & markup for UX/motion anti-patterns
node skills/craft-ux-motion/scripts/scan-ux-motion.mjs /path/to/your-app
node skills/craft-ux-motion/scripts/scan-ux-motion.mjs /path/to/your-app --json

# Scan codebase for structural entropy, paper linters & prose context tax (report-only; exits 0 on valid targets, 1 on parse/input error)
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --gates
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --prose
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --large-file-lines 350 --gates --json

# Enforce a blocking prose byte budget (exits 2 when total prose bytes exceed the limit)
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --prose-budget-bytes 32768

# Freeze legacy debt & enforce a line-number-free ratchet in CI
# Exit codes: 0 = no confirmed regression (may include indeterminate items), 2 = regressed (full report printed), 1 = error
# Relative baseline paths resolve from cwd
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --write-baseline /path/to/your-repo/.craft/entropy-baseline.json
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --baseline /path/to/your-repo/.craft/entropy-baseline.json
```

### Checks Covered

**`scan-ux-motion.mjs`**
- `transition-all` — Explicit or implicit CSS `transition: all` (e.g. `transition: 200ms ease`) or Tailwind `transition-all`
- `layout-thrashing-transition` — CSS transitions targeting `width`, `height`, `max-height`, `top`, `left`, `right`, `bottom`, `margin`, or `padding`
- `missing-reduced-motion` — Active animations/transitions present without `prefers-reduced-motion`, `motion-reduce:`, or `useReducedMotion`
- `ad-hoc-motion-tokens` — Scattered magic-number durations and curves without centralized motion tokens
- `icon-button-missing-label` — Icon-only `<button>` elements missing a non-empty `aria-label`, `aria-labelledby`, or `title`

**`scan-entropy.mjs`**
- `largeFiles` — Oversized source files exceeding line threshold (default `400`, with explicit truncation metadata when capped by `--top`)
- `circularDependencies` — Unique static and literal dynamic `import`/`require` cycles across JS/TS/Vue/Svelte files (following TypeScript ESM extension substitution)
- `parallelSuffixClusters` — Coexisting `foo` + `fooV2` / `foo-legacy` / `foo-old` / `foo-new` / `foo-copy` clusters
- `duplicateBasenames` — Generic utility filenames (`utils`, `helpers`, `constants`, etc.) scattered across `>= 3` directories
- `deepRelativeImports` — Cross-layer `../../../` parent traversals
- `unreferencedCandidates` — Static zero-in-degree module candidates to audit for dead code (advisory only)
- `--gates` (`gates`) — Report-only static audit of `.github/workflows`, `package.json`, `Makefile`, and local `*.sh` call chains for ESLint, Biome, Oxlint, TypeScript, Ruff, Mypy, Pyright, golangci-lint, and Clippy (`unwired`, `soft-masked`, `unknown`, and `verify-typecheck` advisory for IDE-only `tsconfig.json`). Verifies in-repo command wiring and exit-status propagation only (not tool installation, rule effectiveness, or branch protection)
- `--prose` / `--prose-budget-bytes <N>` (`prose`) — Inventories agent-facing `rule`, `skill`, and `spec` files with exact raw byte counts (excluding `fixtures/` / `testdata/`), flags `bloated-agents` (`AGENTS.md` > 200 lines) and competing same-scope `duplicate-rule` files while deduplicating in-repo symlink pointers and reporting unresolved links, and exits `2` when `--prose-budget-bytes` is exceeded
- `--write-baseline` / `--baseline` (`ratchet`) — Full untruncated, line-number-free debt ratchet (including Tarjan SCC cycle edges and gate debt) that exits `2` on new, worsened, or swapped debt while printing the full report, tightens atomically only when clean, and preserves `indeterminate` opaque gate debt (note: `pass` means no confirmed regression and may still include `indeterminate` entries)

---

## Repository Structure

```text
coding-to-craft/
├── assets/
│   ├── hero-en-light.svg / hero-en-dark.svg
│   ├── hero-zh-light.svg / hero-zh-dark.svg
│   └── social-preview.png
├── skills/
│   ├── craft-ux-motion/
│   │   ├── SKILL.md
│   │   ├── references/verification-matrix.md
│   │   └── scripts/scan-ux-motion.mjs
│   └── craft-architecture/
│       ├── SKILL.md
│       ├── references/audit-playbook.md
│       └── scripts/
│           ├── scan-entropy.mjs
│           ├── entropy-core.mjs
│           ├── gate-parsers.mjs
│           ├── scan-gates.mjs
│           ├── scan-prose.mjs
│           └── entropy-ratchet.mjs
├── tests/
│   ├── ux-motion.test.mjs
│   ├── entropy.test.mjs
│   ├── gates-ratchet.test.mjs
│   ├── prose.test.mjs
│   └── runtime-parity.test.mjs
├── package.json
└── LICENSE
```

## License

[MIT](./LICENSE)
