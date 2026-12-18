import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanEntropy } from '../skills/craft-architecture/scripts/scan-entropy.mjs';
import { scanProse } from '../skills/craft-architecture/scripts/scan-prose.mjs';

const entropyScript = fileURLToPath(new URL('../skills/craft-architecture/scripts/scan-entropy.mjs', import.meta.url));
const entropyCli = (root, ...args) => spawnSync(process.execPath, [entropyScript, root, ...args], { cwd: root, encoding: 'utf8' });

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'craft-prose-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(root, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return root;
}

function symlinkOrSkip(t, target, link, type) {
  try {
    fs.symlinkSync(target, link, type);
    return true;
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    t.skip('Windows symlink creation requires additional privileges');
    return false;
  }
}

test('prose scanner classifies rules, skills, and specs with raw byte counts and keeps tests/AGENTS.md', (t) => {
  const agentsContent = 'rule\n'.repeat(201);
  const testsAgentsContent = 'test instructions\n';
  const skillContent = '# 技能说明\n中文三字节\n';
  const specContent = '# Architecture\n';
  const claudeContent = 'duplicate copy\n';
  const root = fixture(t, {
    'AGENTS.md': agentsContent,
    'CLAUDE.md': claudeContent,
    'tests/AGENTS.md': testsAgentsContent,
    'skills/demo/SKILL.md': skillContent,
    'skills/demo/references/guide.md': 'ref\n',
    'docs/design.md': specContent,
    'tests/fixtures/AGENTS.md': 'ignored fixture\n'.repeat(300),
    'node_modules/pkg/AGENTS.md': 'ignored dep\n',
    'src/index.ts': 'export const ok = true;\n',
  });
  // Verify exact raw Buffer byte measurement even on invalid UTF-8 sequences.
  fs.writeFileSync(path.join(root, 'docs/raw.txt'), Buffer.from([0x61, 0xff]));

  assert.equal(scanEntropy(root).prose, undefined);

  const prose = scanProse(root);
  assert.equal(prose.budgetBytes, null);
  assert.equal(prose.budgetExceeded, false);
  const expectedTotal = Buffer.byteLength(
    agentsContent + testsAgentsContent + claudeContent + skillContent + 'ref\n' + specContent,
    'utf8',
  ) + 2;
  assert.deepEqual(prose.summary, {
    filesTotal: 7,
    totalBytes: expectedTotal,
    totalLines: 201 + 1 + 1 + 2 + 1 + 1 + 1,
    ruleFiles: 3,
    ruleBytes: Buffer.byteLength(agentsContent + testsAgentsContent + claudeContent, 'utf8'),
    skillFiles: 2,
    skillBytes: Buffer.byteLength(skillContent + 'ref\n', 'utf8'),
    specFiles: 2,
    specBytes: Buffer.byteLength(specContent, 'utf8') + 2,
    duplicateRules: 1,
    bloatedAgents: 1,
    unresolvedSymlinks: 0,
  });

  const byFile = new Map(prose.files.map((item) => [item.file, item]));
  assert.deepEqual(byFile.get('AGENTS.md').flags, ['bloated-agents']);
  assert.deepEqual(byFile.get('CLAUDE.md').flags, ['duplicate-rule']);
  assert.deepEqual(byFile.get('tests/AGENTS.md').flags, []);
  assert.equal(byFile.get('docs/raw.txt').bytes, 2);
  assert.equal(byFile.get('skills/demo/references/guide.md').category, 'skill');
});

test('prose scanner counts in-repo symlinked rules once, deduplicates pointers, and flags unresolved links', (t) => {
  const outside = fixture(t, { 'AGENTS.md': 'outside\n'.repeat(50) });

  // Case 1: real AGENTS.md + deduplicated CLAUDE.md pointer + outside symlink + dir symlink.
  const root1 = fixture(t, {
    'AGENTS.md': 'line\n'.repeat(200),
    'docs/notes.md': 'ok\n',
  });
  if (!symlinkOrSkip(t, 'AGENTS.md', path.join(root1, 'CLAUDE.md'), 'file')) return;
  if (!symlinkOrSkip(t, path.join(outside, 'AGENTS.md'), path.join(root1, 'GEMINI.md'), 'file')) return;
  if (!symlinkOrSkip(t, outside, path.join(root1, 'docs/linked-dir'), 'dir')) return;

  const prose1 = scanProse(root1);
  assert.deepEqual(prose1.symlinks, ['CLAUDE.md']);
  assert.deepEqual(prose1.unresolvedSymlinks, ['GEMINI.md']);
  assert.equal(prose1.summary.duplicateRules, 0);
  assert.equal(prose1.summary.bloatedAgents, 0);
  assert.equal(prose1.summary.unresolvedSymlinks, 1);
  assert.deepEqual(prose1.files.map((item) => item.file), ['AGENTS.md', 'docs/notes.md']);

  // Case 2: AGENTS.md -> rules.md (unclassified target) + CLAUDE.md -> rules.md must count once and enforce budget.
  const root2 = fixture(t, { 'rules.md': 'a'.repeat(1000) });
  if (!symlinkOrSkip(t, 'rules.md', path.join(root2, 'AGENTS.md'), 'file')) return;
  if (!symlinkOrSkip(t, 'rules.md', path.join(root2, 'CLAUDE.md'), 'file')) return;

  const prose2 = scanProse(root2, { budgetBytes: 8 });
  assert.equal(prose2.summary.totalBytes, 1000);
  assert.equal(prose2.budgetExceeded, true);
  assert.deepEqual(prose2.files.map((item) => item.file), ['AGENTS.md']);
  assert.deepEqual(prose2.symlinks, ['CLAUDE.md']);

  // Case 3: CLAUDE.md -> tests/fixtures/AGENTS.md (excluded target) must still be counted when exposed at root.
  const root3 = fixture(t, { 'tests/fixtures/AGENTS.md': 'b'.repeat(1000) });
  if (!symlinkOrSkip(t, 'tests/fixtures/AGENTS.md', path.join(root3, 'CLAUDE.md'), 'file')) return;

  const prose3 = scanProse(root3, { budgetBytes: 8 });
  assert.equal(prose3.summary.totalBytes, 1000);
  assert.equal(prose3.budgetExceeded, true);
  assert.deepEqual(prose3.symlinks, []);
  assert.deepEqual(prose3.files.map((item) => item.file), ['CLAUDE.md']);

  // Case 4: Valid in-repo filenames starting with ".." (e.g. "..rules.md") must not be mistaken for parent traversal.
  const root4 = fixture(t, { '..rules.md': 'c'.repeat(1000) });
  if (!symlinkOrSkip(t, '..rules.md', path.join(root4, 'AGENTS.md'), 'file')) return;

  const prose4 = scanProse(root4, { budgetBytes: 8 });
  assert.equal(prose4.summary.totalBytes, 1000);
  assert.equal(prose4.budgetExceeded, true);
  assert.deepEqual(prose4.unresolvedSymlinks, []);

  // Case 5: AGENTS.md -> docs/rules.md must retain rule identity (bloated-agents + scope) without double-counting bytes.
  const root5 = fixture(t, {
    'docs/rules.md': 'line\n'.repeat(201),
    'CLAUDE.md': 'independent\n',
  });
  if (!symlinkOrSkip(t, 'docs/rules.md', path.join(root5, 'AGENTS.md'), 'file')) return;

  const prose5 = scanProse(root5);
  assert.equal(prose5.summary.bloatedAgents, 1);
  assert.equal(prose5.summary.duplicateRules, 1);
  assert.equal(
    prose5.summary.totalBytes,
    Buffer.byteLength('line\n'.repeat(201) + 'independent\n', 'utf8'),
  );

  // Case 6: Cross-package shared AGENTS.md symlink preserves scope for sibling package without double-counting bytes,
  // and symlinked rule directories (e.g. .cursor/rules) are surfaced under unresolvedSymlinks.
  const root6 = fixture(t, {
    'packages/a/AGENTS.md': 'shared\n',
    'packages/b/CLAUDE.md': 'local\n',
    'shared-cursor/one.mdc': 'rule\n',
  });
  if (!symlinkOrSkip(t, '../a/AGENTS.md', path.join(root6, 'packages/b/AGENTS.md'), 'file')) return;
  fs.mkdirSync(path.join(root6, '.cursor'), { recursive: true });
  if (!symlinkOrSkip(t, '../shared-cursor', path.join(root6, '.cursor/rules'), 'dir')) return;

  const prose6 = scanProse(root6);
  assert.equal(prose6.summary.duplicateRules, 1);
  assert.deepEqual(prose6.symlinks, ['packages/b/AGENTS.md']);
  assert.deepEqual(prose6.unresolvedSymlinks, ['.cursor/rules']);

  // Case 7: .clinerules can be either a file symlink (must count bytes & enforce budget) or a directory symlink (unresolved).
  const root7 = fixture(t, { 'rules.md': 'd'.repeat(1000) });
  if (!symlinkOrSkip(t, 'rules.md', path.join(root7, '.clinerules'), 'file')) return;
  const prose7 = scanProse(root7, { budgetBytes: 8 });
  assert.equal(prose7.summary.totalBytes, 1000);
  assert.equal(prose7.budgetExceeded, true);
  assert.deepEqual(prose7.unresolvedSymlinks, []);
  const cli7 = entropyCli(root7, '--prose-budget-bytes', '8');
  assert.equal(cli7.status, 2);

  const root7Dir = fixture(t, { 'shared-cline/one.md': 'rule\n' });
  if (!symlinkOrSkip(t, 'shared-cline', path.join(root7Dir, '.clinerules'), 'dir')) return;
  const prose7Dir = scanProse(root7Dir);
  assert.deepEqual(prose7Dir.unresolvedSymlinks, ['.clinerules']);

  // Case 8: Shared secondary rule symlink across sibling packages preserves tool competition in target package.
  const root8 = fixture(t, {
    'packages/a/CLAUDE.md': 'shared\n',
    'packages/b/GEMINI.md': 'other\n',
  });
  if (!symlinkOrSkip(t, '../a/CLAUDE.md', path.join(root8, 'packages/b/CLAUDE.md'), 'file')) return;
  const prose8 = scanProse(root8);
  assert.equal(prose8.summary.duplicateRules, 1);
  assert.deepEqual(
    prose8.files.filter((item) => item.flags.includes('duplicate-rule')).map((item) => item.file),
    ['packages/b/GEMINI.md'],
  );
});

test('prose scanner scopes duplicate-rule per project directory without sibling cross-contamination', (t) => {
  // Independent sibling packages must not flag each other; singular fixture/ directory is not silently excluded.
  const mono = fixture(t, {
    'packages/a/AGENTS.md': 'a\n',
    'packages/b/CLAUDE.md': 'b\n',
    'packages/c/.cursor/rules/one.mdc': 'c1\n',
    'packages/c/.cursor/rules/two.mdc': 'c2\n',
    'fixture/AGENTS.md': 'kept\n',
  });
  const monoProse = scanProse(mono);
  assert.equal(monoProse.summary.duplicateRules, 0);
  assert.ok(monoProse.files.some((item) => item.file === 'fixture/AGENTS.md'));

  // Competing tools in the same logical root scope (including .cursor/rules/CLAUDE.md vs .github/copilot-instructions.md).
  const rootCompeting = fixture(t, {
    '.cursor/rules/CLAUDE.md': 'a\n',
    '.github/copilot-instructions.md': 'b\n',
  });
  const competingProse = scanProse(rootCompeting);
  assert.equal(competingProse.summary.duplicateRules, 2);
  assert.deepEqual(
    competingProse.files.filter((item) => item.flags.includes('duplicate-rule')).map((item) => item.file).sort(),
    ['.cursor/rules/CLAUDE.md', '.github/copilot-instructions.md'],
  );

  // Ancestor AGENTS.md flags nested secondary tool rules under its subtree.
  const ancestor = fixture(t, {
    'AGENTS.md': 'root\n',
    'packages/b/CLAUDE.md': 'nested\n',
  });
  assert.equal(scanProse(ancestor).summary.duplicateRules, 1);

  // AGENTS.md inside a secondary tool directory (.cursor/rules/AGENTS.md) stays a Cursor rule and never self-duplicates.
  const cursorNamedAgents = fixture(t, {
    '.cursor/rules/AGENTS.md': 'rule\n'.repeat(201),
  });
  const cursorProse = scanProse(cursorNamedAgents);
  assert.equal(cursorProse.summary.duplicateRules, 0);
  assert.equal(cursorProse.summary.bloatedAgents, 0);
});

test('CLI --prose-budget-bytes enforces exact boundary, --top 0 markdown stays consistent, and invalid args fail early', (t) => {
  const root = fixture(t, {
    'AGENTS.md': 'hello\n',
    'src/app.ts': 'export const x = 1;\n',
  });
  const exactBytes = Buffer.byteLength('hello\n', 'utf8');

  const pass = entropyCli(root, '--prose-budget-bytes', String(exactBytes), '--json');
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(JSON.parse(pass.stdout).prose.budgetExceeded, false);

  // --top 0 must not claim "No agent-facing prose files found." when files exist.
  const topZero = entropyCli(root, '--prose', '--top', '0');
  assert.equal(topZero.status, 0, topZero.stderr);
  assert.match(topZero.stdout, /Showing 0 of 1 prose files\./);
  assert.doesNotMatch(topZero.stdout, /No agent-facing prose files found\./);

  // Negative-control proof: 1 byte below actual total must exit 2 and refuse to write baseline.
  const baselinePath = path.join(root, '.craft/baseline.json');
  const fail = entropyCli(root, '--prose-budget-bytes', String(exactBytes - 1), '--write-baseline', baselinePath);
  assert.equal(fail.status, 2, fail.stderr);
  assert.match(fail.stdout, /## Prose context tax/);
  assert.match(fail.stdout, /EXCEEDED/);
  assert.equal(fs.existsSync(baselinePath), false);

  // All invalid values (including repeated flag where an earlier value is invalid) fail with uniform message.
  for (const badArgs of [
    ['--prose-budget-bytes', '0'],
    ['--prose-budget-bytes', '-1'],
    ['--prose-budget-bytes', '1.5'],
    ['--prose-budget-bytes', '0', '--prose-budget-bytes', String(exactBytes)],
  ]) {
    const bad = entropyCli(root, ...badArgs);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--prose-budget-bytes requires a positive integer/);
  }
});
