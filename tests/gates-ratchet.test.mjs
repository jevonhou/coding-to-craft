import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectEntropy } from '../skills/craft-architecture/scripts/scan-entropy.mjs';

const entropyScript = fileURLToPath(new URL('../skills/craft-architecture/scripts/scan-entropy.mjs', import.meta.url));
const inspectGates = (root) => inspectEntropy(root, { gates: true }).gates;
const entropyCli = (root, ...args) => spawnSync(process.execPath, [entropyScript, root, ...args], { cwd: root, encoding: 'utf8' });

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'craft-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(root, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return root;
}

function symlinkOrSkip(t, target, link) {
  try {
    fs.symlinkSync(target, link);
    return true;
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    t.skip('Windows symlink creation requires additional privileges');
    return false;
  }
}

test('gate verification follows workflow, package, Make prerequisite and shell calls with scoped masking', (t) => {
  const root = fixture(t, {
    '.eslintrc.cjs': '',
    'package.json': JSON.stringify({ scripts: { lint: 'npm --prefix packages/web/ run verify' } }),
    'packages/web/package.json': JSON.stringify({ scripts: { verify: 'make lint' } }),
    'packages/web/eslint.config.mjs': '',
    'packages/web/biome.jsonc': '{}',
    'packages/web/.oxlintrc.json': '{}',
    'packages/web/pyrightconfig.json': '{}',
    'packages/api/ruff.toml': '',
    'packages/api/.golangci.yaml': '',
    'packages/web/Makefile': 'lint: check\ncheck:\n\t@bash -e ./scripts/check.sh\n',
    'packages/web/scripts/check.sh': [
      '#!/usr/bin/env bash', 'echo "eslint || true"; npx eslint .', 'biome check . || :',
      'set +e', 'oxlint .', 'set -e', 'pyright; true',
    ].join('\n'),
    '.github/workflows/lint.yaml': [
      'jobs:', '  web:', '    strategy:', '      fail-fast: false', '    continue-on-error: false',
      '    defaults:', '      run:', '        working-directory: packages/web',
      '    steps:', '      - name: check', '        continue-on-error: false',
      '        run: |', '          echo "eslint || true"', '          pnpm run verify',
      '  api:', '    continue-on-error: true', '    steps:', '    - run: ruff check .',
      '      working-directory: packages/api', '      continue-on-error: false',
      '  go:', '    steps:', '      - run: golangci-lint run', '        continue-on-error: true',
      '        working-directory: packages/api',
    ].join('\n'),
  });
  const gates = inspectGates(root);
  assert.equal(gates.hasCiWorkflows, true);
  assert.deepEqual(gates.summary, { totalChecks: 7, unwired: 1, softMasked: 4, unknown: 0, advisory: 0 });
  const check = (tool, pkg = 'packages/web') => gates.checks.find((item) => item.tool === tool && item.package === pkg);
  assert.deepEqual(check('eslint').findings, []);
  assert.equal(check('eslint').ci, 'wired');
  assert.equal(check('eslint', '.').ci, 'unwired');
  assert.deepEqual(check('biome').findings, [
    { code: 'soft-masked', channel: 'local', level: 'debt' }, { code: 'soft-masked', channel: 'ci', level: 'debt' },
  ]);
  assert.equal(check('ruff', 'packages/api').ci, 'masked');
  assert.equal(check('golangci-lint', 'packages/api').ci, 'masked');
  assert.ok(check('eslint').evidence.some(({ file, line }) => file === '.github/workflows/lint.yaml' && line === 14));
  assert.ok(check('oxlint').evidence.some(({ file, line }) => file === 'packages/web/scripts/check.sh' && line === 5));
  assert.ok(check('pyright').evidence.some(({ file, line }) => file === 'packages/web/scripts/check.sh' && line === 7));
  assert.equal(check('pyright').ci, 'wired');
});

test('local-only checks distinguish paper linters, config-free tsc calls and IDE tsconfig', (t) => {
  const root = fixture(t, {
    'package.json': JSON.stringify({ scripts: { compile: 'tsc src/a.ts', test: 'node --test' } }),
    'tsconfig.json': '// "composite": true\n{}',
    'intent/tsconfig.json': '{}',
    'intent/package.json': JSON.stringify({ scripts: { typecheck: 'tsc src/a.ts' } }),
    'pyproject.toml': '[tool.ruff.lint]\n[tool.mypy]\n[tool.pyright]\n',
    '.golangci.yml': '',
    'Cargo.toml': '[lints.clippy]\n',
    'biome.json': '{}',
    'Makefile': 'check:\n\tuv run ruff check .\n\tpython3 -m mypy .\n\tgolangci-lint run\n\tcargo clippy\n',
  });
  const gates = inspectGates(root);
  assert.equal(gates.hasCiWorkflows, false);
  assert.ok(gates.checks.every(({ ci }) => ci === 'not-configured'));
  assert.deepEqual(gates.checks.filter(({ local }) => local === 'wired').map(({ tool }) => tool).sort(),
    ['clippy', 'golangci-lint', 'mypy', 'ruff']);
  const findings = (config, tool) => gates.checks.find((check) => check.config === config && check.tool === tool).findings;
  assert.deepEqual(findings('tsconfig.json', 'tsc'), [{ code: 'verify-typecheck', channel: 'both', level: 'advisory' }]);
  for (const [config, tool] of [['intent/tsconfig.json', 'tsc'], ['pyproject.toml', 'pyright'], ['biome.json', 'biome']]) {
    assert.deepEqual(findings(config, tool), [{ code: 'unwired', channel: 'local', level: 'debt' }]);
  }
});

test('workspace selectors and explicit config paths confirm only targeted checks and flag CI-unwired local scripts', (t) => {
  const root = fixture(t, {
    'package.json': JSON.stringify({ workspaces: ['packages/*', '!packages/ignored'], scripts: {
      gate: 'pnpm --filter @scope/web verify', cyclic: 'yarn run loop', loop: 'bun run cyclic',
    } }),
    'biome.json': '{}',
    'packages/web/package.json': JSON.stringify({ name: '@scope/web', eslintConfig: {}, scripts: {
      verify: 'bun run lint', lint: 'eslint .', check: 'tsc -p tsconfig.json',
    } }),
    'packages/web/tsconfig.json': '{}',
    'packages/unused/biome.json': '{}',
    'packages/ignored/package.json': JSON.stringify({ scripts: { check: 'biome check .' } }),
    'packages/ignored/biome.json': '{}',
    'nested/biome.json': '{}',
    '.github/workflows/check.yml': [
      'jobs:', '  check:', '    steps:', '      - run: yarn workspace @scope/web run verify',
      '      - run: >-', '          npm --workspaces', '          run check',
      '      - run: "echo \\"biome check . || true\\""',
      '      - run: npx biome check --config-path nested/biome.json .',
    ].join('\n'),
  });
  const gates = inspectGates(root);
  const states = Object.fromEntries(gates.checks.map(({ config, ci, local }) => [config, [local, ci]]));
  assert.deepEqual(states, {
    'biome.json': ['unwired', 'unwired'],
    'nested/biome.json': ['manual-only', 'wired'],
    'packages/ignored/biome.json': ['wired', 'unwired'],
    'packages/unused/biome.json': ['unwired', 'unwired'],
    'packages/web/package.json#eslintConfig': ['wired', 'wired'],
    'packages/web/tsconfig.json': ['wired', 'wired'],
  });
  const ignored = gates.checks.find(({ config }) => config === 'packages/ignored/biome.json');
  assert.deepEqual(ignored.findings, [{ code: 'unwired', channel: 'ci', level: 'debt' }]);
  assert.equal(gates.summary.unwired, 3);
});

test('config rename retains opaque CI debt while resolving local debt', (t) => {
  const workflow = (run) => 'jobs:\n  lint:\n    steps:\n      - run: ' + run + '\n';
  const root = fixture(t, { '.eslintrc.json': '{}', 'package.json': '{"scripts":{"lint":"eslint . || true"}}',
    '.github/workflows/lint.yml': workflow('eslint . || true') });
  assert.equal(entropyCli(root, '--write-baseline', 'debt.json').status, 0);
  fs.renameSync(path.join(root, '.eslintrc.json'), path.join(root, 'eslint.config.mjs'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"scripts":{"lint":"eslint ."}}');
  fs.writeFileSync(path.join(root, '.github/workflows/lint.yml'), workflow('bash -c "$RUN_LINT"'));
  const result = entropyCli(root, '--write-baseline', 'debt.json', '--json');
  assert.equal(result.status, 0, result.stderr);
  const { ratchet } = JSON.parse(result.stdout);
  assert.deepEqual(ratchet.resolved.map(({ key }) => key[3]), ['local']);
  assert.deepEqual(ratchet.indeterminate.map(({ key }) => key.slice(2)), [['.eslintrc.json', 'ci']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'debt.json'))).entries, ratchet.indeterminate);
  fs.writeFileSync(path.join(root, '.eslintrc.json'), '{}');
  fs.appendFileSync(path.join(root, '.github/workflows/lint.yml'), '      - run: eslint --config .eslintrc.json .\n');
  const exact = entropyCli(root, '--write-baseline', 'debt.json', '--json');
  assert.equal(exact.status, 0, exact.stderr);
  assert.deepEqual(JSON.parse(exact.stdout).ratchet.resolved, ratchet.indeterminate);
});

test('tightening legacy both-channel debt updates the baseline through its symlink', (t) => {
  const partialRoot = fixture(t, {
    '.eslintrc.json': '{}',
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    '.github/workflows/ci.yml': 'on: [push]\njobs:\n  test:\n    steps:\n      - run: npm test\n',
  });
  const shared = path.join(partialRoot, 'shared-debt.json');
  fs.writeFileSync(shared, JSON.stringify({
    formatVersion: 1, policyVersion: 1, largeFileLines: 400,
    entries: [{ rule: 'unwired-gate', key: ['.', 'eslint', '.eslintrc.json', 'both'], value: 1 }],
  }));
  const link = path.join(partialRoot, 'debt-link.json');
  if (!symlinkOrSkip(t, shared, link)) return;
  fs.writeFileSync(path.join(partialRoot, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test' } }));
  const tightened = entropyCli(partialRoot, '--write-baseline', link, '--json');
  assert.equal(tightened.status, 0, tightened.stderr);
  assert.deepEqual(JSON.parse(tightened.stdout).ratchet.resolved.map(({ key }) => key[3]), ['local']);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(shared)).entries, [
    { rule: 'unwired-gate', key: ['.', 'eslint', '.eslintrc.json', 'ci'], value: 1 },
  ]);
});

test('gate regressions cover channel boundaries, non-errexit shells, workflow and Make defaults, and npm exec', (t) => {
  const tsRoot = fixture(t, {
    'tsconfig.json': '{}',
    'package.json': JSON.stringify({ scripts: { build: 'node scripts/build.mjs' } }),
    '.github/workflows/ci.yml': 'on: push\njobs:\n  test:\n    steps:\n      - run: node --test\n',
  });
  const tsCheck = inspectGates(tsRoot).checks[0];
  assert.equal(tsCheck.local, 'unknown');
  assert.equal(tsCheck.ci, 'unwired');
  assert.ok(tsCheck.findings.some(({ code, channel }) => code === 'unwired' && channel === 'ci'));

  // 3. tsc -b --clean, tsc --version, if: ${{ false }}, unused workflow_call, non-errexit scripts, .PHONY + make -n, npm exec --, folded YAML
  const edgeRoot = fixture(t, {
    'tsconfig.json': '{}',
    'eslint.config.mjs': '',
    'biome.json': '{}',
    'ruff.toml': '',
    'oxlint.json': '{}',
    '.golangci.yml': '',
    'package.json': JSON.stringify({ scripts: { bad: 'biome check .; echo done', ok: 'npm exec -- oxlint .' } }),
    'scripts/lint.sh': '#!/usr/bin/env bash\nruff check .\necho done\n',
    'Makefile': '.PHONY: lint\ntest:\n\t@echo ok\nlint:\n\tgolangci-lint run\n',
    '.github/workflows/reusable.yml': 'on:\n  workflow_call:\njobs:\n  lint:\n    steps:\n      - run: eslint .\n',
    '.github/workflows/ci.yml': [
      'on: push',
      'jobs:',
      '  checks:',
      '    steps:',
      '      - run: tsc -b --clean',
      '      - run: tsc --version',
      '      - if: ${{ false }}',
      '        run: eslint .',
      '      - run: bash ./scripts/lint.sh',
      '      - run: make',
      '      - run: make -n lint',
      '      - run: >-',
      '          echo preflight',
      '',
      '          npm exec -- oxlint .',
    ].join('\n'),
  });
  const edgeGates = inspectGates(edgeRoot);
  const byTool = (tool) => edgeGates.checks.find((item) => item.tool === tool);
  assert.equal(byTool('tsc').ci, 'unwired');
  assert.deepEqual(byTool('tsc').findings, [{ code: 'verify-typecheck', channel: 'both', level: 'advisory' }]);
  assert.equal(byTool('eslint').ci, 'unwired');
  assert.equal(byTool('biome').local, 'masked');
  assert.equal(byTool('ruff').ci, 'masked');
  assert.equal(byTool('golangci-lint').ci, 'unwired');
  assert.equal(byTool('oxlint').local, 'wired');
  assert.equal(byTool('oxlint').ci, 'wired');

  const r2Root = fixture(t, {
    'tsconfig.json': '{}',
    'packages/web/tsconfig.json': '{}',
    'packages/web/eslint.config.mjs': '',
    'packages/web/package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }),
    'biome.json': '{}',
    'ruff.toml': '',
    'oxlint.json': '{}',
    '.golangci.yml': '',
    'mypy.ini': '',
    'package.json': JSON.stringify({ scripts: {
      typecheck: 'tsc -p packages/web --noEmit',
      ex: 'exec biome check .; echo unreachable',
    } }),
    'scripts/shebang.sh': '#!/bin/bash -e\nruff check .\necho done\n',
    'Makefile': '.DEFAULT_GOAL := test\nlint:\n\tgolangci-lint run\ntest:\n\t@echo ok\ncheck:\n\tmypy .\n',
    '.github/workflows/flow-reusable.yml': 'on: {workflow_call: {}}\njobs:\n  g:\n    steps:\n      - run: golangci-lint run\n',
    '.github/workflows/ci.yml': [
      'on: push',
      'jobs:',
      '  check:',
      '    steps:',
      '      - run: tsc -v',
      '      - if: ${{ github.ref == \'refs/heads/main\' }}',
      '        run: npm --prefix packages/web run lint',
      '      - run: bash ./scripts/shebang.sh',
      '      - run: make',
      '      - run: make -Iinclude check',
      '      - run: npm exec --package=oxlint -- oxlint .',
    ].join('\n'),
  });
  const r2 = inspectGates(r2Root);
  const r2Check = (tool, pkg = '.') => r2.checks.find((item) => item.tool === tool && item.package === pkg);
  assert.deepEqual(r2Check('tsc', '.').findings, [{ code: 'verify-typecheck', channel: 'both', level: 'advisory' }]);
  assert.equal(r2Check('tsc', 'packages/web').local, 'wired');
  assert.equal(r2Check('eslint', 'packages/web').ci, 'unknown');
  assert.equal(r2Check('biome').local, 'wired');
  assert.equal(r2Check('ruff').ci, 'masked');
  assert.equal(r2Check('golangci-lint').ci, 'unwired');
  assert.equal(r2Check('mypy').ci, 'wired');
  assert.equal(r2Check('oxlint').ci, 'wired');
});

test('implicit target baseline creation succeeds and corrupt manifests cannot erase debt', (t) => {
  const root = fixture(t, { 'packages/web/package.json': '{"eslintConfig":{}}' });
  const write = () => spawnSync(process.execPath, [entropyScript, '--write-baseline', 'debt.json'],
    { cwd: root, encoding: 'utf8' });
  const created = write();
  assert.equal(created.status, 0, created.stderr);
  const baseline = path.join(root, 'debt.json');
  const before = fs.readFileSync(baseline, 'utf8');
  assert.equal(JSON.parse(before).entries[0].rule, 'unwired-gate');
  fs.writeFileSync(path.join(root, 'packages/web/package.json'), '{');
  const corrupt = write();
  assert.equal(corrupt.status, 1, corrupt.stderr);
  assert.match(corrupt.stderr, /^Invalid JSON in packages\/web\/package\.json:/);
  assert.equal(corrupt.stdout, '');
  assert.equal(fs.readFileSync(baseline, 'utf8'), before);
});
