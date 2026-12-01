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
  assert.deepEqual(gates.summary, { totalChecks: 7, unwired: 1, softMasked: 5, unknown: 0, advisory: 0 });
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

test('baseline creation records every cycle edge and debt entry before display caps and creates parent directories', (t) => {
  const root = fixture(t, {
    ...Object.fromEntries(Array.from({ length: 32 }, (_, index) => [
      'cycle-' + index + '.ts', "import './cycle-" + index + "';\nimport './cycle-" +
        ((index + 1) % 32) + "';\nimport '../../../missing';\n",
    ])),
    'cycle-z.ts': "// bridge\nimport './cycle-z';\nimport './cycle-0';\nimport './orphan';\n",
    'orphan.ts': 'export {};', 'unreferenced.ts': 'export {};',
    'model/item.py': '', 'model/itemV2.py': '',
    'one/utils.py': '', 'two/utils.py': '', 'three/utils.py': '',
  });
  const created = entropyCli(root, '--write-baseline', '.craft/debt.json', '--large-file-lines', '3', '--top', '0', '--json');
  assert.equal(created.status, 0, created.stderr);
  const report = JSON.parse(created.stdout);
  assert.equal(report.gates.summary.totalChecks, 0);
  assert.equal(report.circularDependencies.length, 30);
  assert.equal(report.deepRelativeImports.length, 30);
  const { formatVersion, policyVersion, largeFileLines, entries } = JSON.parse(fs.readFileSync(path.join(root, '.craft/debt.json')));
  assert.deepEqual([formatVersion, policyVersion, largeFileLines], [1, 1, 3]);
  const keys = (rule) => entries.filter((entry) => entry.rule === rule).map(({ key }) => key);
  assert.equal(keys('cycle-edge').length, 65);
  assert.ok(keys('cycle-edge').some(([from, to]) => from === 'cycle-z.ts' && to === 'cycle-z.ts'));
  assert.ok(keys('cycle-edge').every(([from, to]) => from !== 'cycle-z.ts' || to === 'cycle-z.ts'));
  assert.equal(keys('deep-import').length, 32);
  assert.deepEqual(keys('parallel-suffix'), [['model', 'item', 'model/item.py'], ['model', 'item', 'model/itemV2.py']]);
  assert.deepEqual(keys('duplicate-basename'), [['utils', 'one'], ['utils', 'three'], ['utils', 'two']]);
  assert.deepEqual(keys('large-file'), [['cycle-z.ts']]);
  assert.equal(entries.length, 103);
});

test('ratchet passes line shifts and reports new, worsened and swapped debt with --top 0', (t) => {
  const root = fixture(t, { 'big.py': '\n'.repeat(5), 'a.ts': "// leading\nimport '../../../a';\n", 'old.py': '\n'.repeat(6) });
  const baseline = path.join(root, 'debt.json');
  assert.equal(entropyCli(root, '--write-baseline', baseline, '--large-file-lines', '4').status, 0);
  const original = fs.readFileSync(baseline, 'utf8');
  fs.writeFileSync(path.join(root, 'a.ts'), "import '../../../a';\n// trailing\n");
  const initial = inspectEntropy(root, { baselinePath: baseline, top: 0 });
  assert.deepEqual(initial.ratchet.summary, { new: 0, worsened: 0, unchanged: 3, improved: 0, resolved: 0, indeterminate: 0 });
  assert.equal(initial.thresholds.largeFileLines, 4);
  fs.writeFileSync(path.join(root, 'big.py'), '\n'.repeat(6));
  fs.renameSync(path.join(root, 'old.py'), path.join(root, 'replacement.py'));
  fs.appendFileSync(path.join(root, 'a.ts'), "import '../../../a';\n");
  const args = ['--top', '0', '--json'];
  for (const flag of ['--baseline', '--write-baseline']) {
    const result = entropyCli(root, flag, baseline, ...args);
    assert.equal(result.status, 2, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.largeFiles, []);
    assert.deepEqual(report.ratchet.new, [{ rule: 'large-file', key: ['replacement.py'], value: 6 }]);
    assert.deepEqual(report.ratchet.worsened, [
      { rule: 'deep-import', key: ['a.ts', '../../../a'], before: 1, after: 2 },
      { rule: 'large-file', key: ['big.py'], before: 5, after: 6 },
    ]);
    assert.deepEqual(report.ratchet.resolved, [{ rule: 'large-file', key: ['old.py'], value: 6 }]);
    assert.equal(fs.readFileSync(baseline, 'utf8'), original);
  }
  assert.match(entropyCli(root, '--baseline', baseline).stdout, /## Debt ratchet: regressed/);
});

test('tightening records improvements and retains both kinds of opaque gate debt', (t) => {
  const root = fixture(t, { '.eslintrc.json': '{}', 'biome.json': '{}', 'big.py': '\n'.repeat(5),
    'package.json': JSON.stringify({ scripts: { lint: 'biome check . || true' } }) });
  const baseline = path.join(root, 'debt.json');
  assert.equal(entropyCli(root, '--write-baseline', baseline, '--large-file-lines', '2').status, 0);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'node scripts/check.mjs' } }));
  fs.writeFileSync(path.join(root, 'big.py'), '\n'.repeat(3));
  const result = entropyCli(root, '--write-baseline', baseline, '--json');
  assert.equal(result.status, 0, result.stderr);
  const { ratchet } = JSON.parse(result.stdout);
  assert.deepEqual(ratchet.summary, { new: 0, worsened: 0, unchanged: 0, improved: 1, resolved: 0, indeterminate: 2 });
  assert.deepEqual(ratchet.indeterminate.map(({ rule }) => rule), ['soft-masked-gate', 'unwired-gate']);
  assert.deepEqual(JSON.parse(fs.readFileSync(baseline)).entries, [
    { rule: 'large-file', key: ['big.py'], value: 3 }, ...ratchet.indeterminate,
  ]);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint . && biome check .' } }));
  const tightened = entropyCli(root, '--write-baseline', baseline, '--json');
  assert.equal(tightened.status, 0, tightened.stderr);
  assert.equal(JSON.parse(tightened.stdout).ratchet.summary.resolved, 2);
  assert.equal(JSON.parse(fs.readFileSync(baseline)).entries.length, 1);
});

test('fixing one masked or unwired channel tightens its debt while the opaque channel stays indeterminate', (t) => {
  const workflow = (run) => 'jobs:\n  lint:\n    steps:\n      - run: ' + run + '\n';
  const root = fixture(t, { '.eslintrc.json': '{}', 'package.json': '{"scripts":{"lint":"eslint . || true"}}',
    '.github/workflows/lint.yml': workflow('eslint . || true') });
  assert.equal(entropyCli(root, '--write-baseline', 'debt.json').status, 0);
  fs.writeFileSync(path.join(root, 'package.json'), '{"scripts":{"lint":"eslint ."}}');
  fs.writeFileSync(path.join(root, '.github/workflows/lint.yml'), workflow('bash -c "$RUN_LINT"'));
  const result = entropyCli(root, '--write-baseline', 'debt.json', '--json');
  assert.equal(result.status, 0, result.stderr);
  const { ratchet } = JSON.parse(result.stdout);
  assert.deepEqual(ratchet.resolved.map(({ key }) => key[3]), ['local']);
  assert.deepEqual(ratchet.indeterminate.map(({ key }) => key[3]), ['ci']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'debt.json'))).entries, ratchet.indeterminate);
});

test('baseline flags reject mismatches, invalid schemas, directories and missing files', (t) => {
  const root = fixture(t, {
    'valid.json': '{"formatVersion":1,"policyVersion":1,"largeFileLines":10,"entries":[]}',
    'bad.json': '{"formatVersion":1,"policyVersion":1,"largeFileLines":10,"entries":[{"rule":"cycle-edge","key":["a"],"value":1}]}',
    'broken.json': '{', 'dir/.keep': '',
  });
  for (const [args, message] of [
    [['--baseline'], /requires a file path/],
    [['--baseline', 'missing.json'], /ENOENT/],
    [['--baseline', 'bad.json'], /invalid entry/],
    [['--baseline', 'broken.json'], /expected valid JSON/],
    [['--write-baseline', 'dir'], /not a file/],
    [['--baseline', 'valid.json', '--write-baseline', 'bad.json'], /Specify only one/],
    [['--baseline', 'valid.json', '--large-file-lines', '11'], /must match the baseline/],
    [['--write-baseline', 'valid.json', '--large-file-lines', '11'], /must match the baseline/],
  ]) {
    const result = entropyCli(root, ...args, '--json');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }
  assert.throws(() => inspectEntropy(root, { baselinePath: path.join(root, 'valid.json'), largeFileLines: 11 }), /must match/);
});

test('regression guards: partial unwired fix, tsc clean, conditional CI, non-errexit shells, Make default, npm exec, folded YAML, symlink baseline', (t) => {
  // 1. Fixing local unwired gate while CI stays unwired resolves local without regressing CI (also normalizes legacy 'both' baselines)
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
  fs.symlinkSync(shared, link);
  fs.writeFileSync(path.join(partialRoot, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test' } }));
  const tightened = entropyCli(partialRoot, '--write-baseline', link, '--json');
  assert.equal(tightened.status, 0, tightened.stderr);
  assert.deepEqual(JSON.parse(tightened.stdout).ratchet.resolved.map(({ key }) => key[3]), ['local']);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(shared)).entries, [
    { rule: 'unwired-gate', key: ['.', 'eslint', '.eslintrc.json', 'ci'], value: 1 },
  ]);

  // 2. Opaque local wrapper must not hide CI unwired debt on tsconfig.json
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

  // 4. Round 2 edge guards: tsc -v, cross-pkg typecheck, flow workflow_call, conditional cross-pkg, bash ignores shebang -e, exec, .DEFAULT_GOAL, make -Iinclude, npm exec --package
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
