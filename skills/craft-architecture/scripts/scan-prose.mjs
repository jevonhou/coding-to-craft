import fs from 'node:fs';
import path from 'node:path';
import { walkEntries } from './entropy-core.mjs';
import { countLines } from './source-signals.mjs';

const AGENTS_MAX_LINES = 200;
const SECONDARY_TOOL_BY_NAME = new Map([
  ['CLAUDE.md', 'claude'],
  ['GEMINI.md', 'gemini'],
  ['COPILOT.md', 'copilot'],
  ['.cursorrules', 'cursor'],
  ['.windsurfrules', 'windsurf'],
  ['.clinerules', 'cline'],
  ['.roorules', 'roo'],
]);
const RULE_DIR_TOOLS = [
  ['/.cursor/rules/', 'cursor'],
  ['/.windsurf/rules/', 'windsurf'],
  ['/.clinerules/', 'cline'],
  ['/.roo/rules/', 'roo'],
  ['/.kiro/steering/', 'kiro'],
  ['/.github/instructions/', 'copilot'],
];
const RULE_DIR_SUFFIXES = RULE_DIR_TOOLS.map(([segment]) => segment.slice(0, -1));
const RULE_EXTS = new Set(['', '.md', '.mdc', '.txt']);
const SKILL_DIRS = [
  '/skills/', '/.claude/skills/', '/.agents/skills/', '/.codex/skills/',
  '/.cursor/skills/', '/.gemini/skills/', '/.opencode/skills/',
];
const SPEC_NAMES = new Set([
  'ARCHITECTURE.md', 'CONVENTIONS.md', 'CONTRIBUTING.md',
  'WORKFLOW.md', 'DESIGN.md', 'HANDOFF.md',
]);
const SPEC_DIRS = ['/docs/', '/specs/', '/spec/', '/adr/', '/rfcs/', '/references/'];
const FIXTURE_DIR_RE = /(?:^|\/)(?:fixtures|__fixtures__|testdata)\//i;

function matchSecondaryRule(rel, name) {
  const padded = `/${rel}`;
  if (padded.endsWith('/.github/copilot-instructions.md')) {
    const prefix = padded.slice(0, -'/.github/copilot-instructions.md'.length).replace(/^\//, '');
    return { scope: prefix || '.', tool: 'copilot' };
  }
  const ext = path.posix.extname(name).toLowerCase();
  if (RULE_EXTS.has(ext)) {
    for (const [segment, tool] of RULE_DIR_TOOLS) {
      const idx = padded.indexOf(segment);
      if (idx !== -1) {
        const prefix = padded.slice(0, idx).replace(/^\//, '');
        return { scope: prefix || '.', tool };
      }
    }
  }
  if (SECONDARY_TOOL_BY_NAME.has(name)) {
    return { scope: path.posix.dirname(rel), tool: SECONDARY_TOOL_BY_NAME.get(name) };
  }
  return null;
}

function isRuleDirPath(rel) {
  const padded = `/${rel}`;
  return RULE_DIR_SUFFIXES.some((suffix) => padded.endsWith(suffix));
}

function classifyProse(rel) {
  if (FIXTURE_DIR_RE.test(rel)) return null;
  const name = path.posix.basename(rel);
  const padded = `/${rel}`;
  const secondary = matchSecondaryRule(rel, name);
  if (secondary) {
    return { category: 'rule', secondary: true, scope: secondary.scope, tool: secondary.tool };
  }
  if (name === 'AGENTS.md') {
    return { category: 'rule', secondary: false, scope: path.posix.dirname(rel), tool: 'agents' };
  }
  if (name === 'SKILL.md' || (name.toLowerCase().endsWith('.md') && SKILL_DIRS.some((segment) => padded.includes(segment)))) {
    return { category: 'skill', secondary: false, scope: null, tool: null };
  }
  if (SPEC_NAMES.has(name) || (/\.(?:md|txt)$/i.test(name) && SPEC_DIRS.some((segment) => padded.includes(segment)))) {
    return { category: 'spec', secondary: false, scope: null, tool: null };
  }
  return null;
}

function resolveInRepoFile(fullPath, realRoot) {
  try {
    const resolved = fs.realpathSync(fullPath);
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return null;
    const rel = path.relative(realRoot, resolved);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function hasAgentsInScopeOrAncestor(scope, agentsScopes) {
  let current = scope;
  while (true) {
    if (agentsScopes.has(current)) return true;
    if (current === '.' || current === '') return false;
    const parent = path.posix.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function entryPriority(entry) {
  if (entry.tool === 'agents') return 0;
  if (entry.category === 'rule') return 1;
  if (entry.category === 'skill') return 2;
  return 3;
}

function readMeasuredFile(filename) {
  const raw = fs.readFileSync(filename);
  return { bytes: raw.length, lines: countLines(raw.toString('utf8')) };
}

export function scanProse(targetDir = '.', { budgetBytes = null } = {}) {
  const target = path.resolve(targetDir);
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${target}`);
  }
  if (budgetBytes !== null && budgetBytes !== undefined) {
    if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1) {
      throw new Error('--prose-budget-bytes requires a positive integer');
    }
  }
  const normalizedBudget = budgetBytes ?? null;
  const realRoot = fs.realpathSync(target);
  const groupsByRealPath = new Map();
  const unresolvedSymlinks = [];

  for (const { filename, isSymlink } of walkEntries(target, { includeSymlinks: true })) {
    const rel = path.relative(target, filename).split(path.sep).join('/');
    const match = classifyProse(rel);
    if (!match) {
      if (isSymlink && !FIXTURE_DIR_RE.test(rel) && isRuleDirPath(rel)) {
        unresolvedSymlinks.push(rel);
      }
      continue;
    }
    const resolved = isSymlink ? resolveInRepoFile(filename, realRoot) : fs.realpathSync(filename);
    if (!resolved) {
      unresolvedSymlinks.push(rel);
      continue;
    }
    const entry = { file: rel, name: path.posix.basename(rel), isSymlink, resolved, ...match };
    const list = groupsByRealPath.get(resolved) ?? [];
    list.push(entry);
    groupsByRealPath.set(resolved, list);
  }

  // Pick one canonical byte-bearing entry per underlying file while preserving all rule scopes.
  const candidates = [];
  const symlinks = [];
  const agentsScopes = new Set();
  const secondaryToolsByScope = new Map();
  const recordSecondaryTool = (scope, tool) => {
    let tools = secondaryToolsByScope.get(scope);
    if (!tools) {
      tools = new Set();
      secondaryToolsByScope.set(scope, tools);
    }
    tools.add(tool);
  };

  for (const [resolved, group] of groupsByRealPath) {
    group.sort((a, b) => entryPriority(a) - entryPriority(b)
      || Number(a.isSymlink) - Number(b.isSymlink)
      || a.file.localeCompare(b.file));
    const [primary, ...aliases] = group;
    const { bytes, lines } = readMeasuredFile(resolved);
    candidates.push({ ...primary, bytes, lines });
    if (primary.tool === 'agents') agentsScopes.add(primary.scope);
    else if (primary.secondary) recordSecondaryTool(primary.scope, primary.tool);
    for (const alias of aliases) {
      if (alias.tool === 'agents') agentsScopes.add(alias.scope);
      else if (alias.secondary && primary.tool !== 'agents') recordSecondaryTool(alias.scope, alias.tool);
      if (alias.isSymlink) symlinks.push(alias.file);
    }
  }

  const totals = { rule: [0, 0], skill: [0, 0], spec: [0, 0] };
  let totalBytes = 0;
  let totalLines = 0;
  let duplicateRules = 0;
  let bloatedAgents = 0;

  const files = candidates.map((item) => {
    const flags = [];
    if (item.tool === 'agents' && item.lines > AGENTS_MAX_LINES) {
      flags.push('bloated-agents');
      bloatedAgents += 1;
    }
    const isDuplicate = item.secondary && (
      hasAgentsInScopeOrAncestor(item.scope, agentsScopes)
      || (secondaryToolsByScope.get(item.scope)?.size ?? 0) >= 2
    );
    if (isDuplicate) {
      flags.push('duplicate-rule');
      duplicateRules += 1;
    }
    totalBytes += item.bytes;
    totalLines += item.lines;
    totals[item.category][0] += 1;
    totals[item.category][1] += item.bytes;
    return { file: item.file, category: item.category, bytes: item.bytes, lines: item.lines, flags };
  });

  files.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  symlinks.sort((a, b) => a.localeCompare(b));
  unresolvedSymlinks.sort((a, b) => a.localeCompare(b));

  return {
    budgetBytes: normalizedBudget,
    budgetExceeded: normalizedBudget !== null && totalBytes > normalizedBudget,
    files,
    symlinks,
    unresolvedSymlinks,
    summary: {
      filesTotal: files.length,
      totalBytes,
      totalLines,
      ruleFiles: totals.rule[0],
      ruleBytes: totals.rule[1],
      skillFiles: totals.skill[0],
      skillBytes: totals.skill[1],
      specFiles: totals.spec[0],
      specBytes: totals.spec[1],
      duplicateRules,
      bloatedAgents,
      unresolvedSymlinks: unresolvedSymlinks.length,
    },
  };
}
