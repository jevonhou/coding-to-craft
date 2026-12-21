import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectEntropy, scanEntropy } from '../skills/craft-architecture/scripts/scan-entropy.mjs';
import { scanUxMotion } from '../skills/craft-ux-motion/scripts/scan-ux-motion.mjs';

const uxScript = fileURLToPath(new URL('../skills/craft-ux-motion/scripts/scan-ux-motion.mjs', import.meta.url));
const entropyScript = fileURLToPath(new URL('../skills/craft-architecture/scripts/scan-entropy.mjs', import.meta.url));

const entropyCli = (root, ...args) => spawnSync(process.execPath, [entropyScript, root, ...args], { cwd: root, encoding: 'utf8' });
const sameContent = (source, ...files) => Object.fromEntries(files.map((file) => [file, source]));

function jsonReport(root, status, ...args) {
  const result = entropyCli(root, ...args, '--json');
  assert.equal(result.status, status, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'craft-scanners-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(root, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return root;
}

function repository(t, files) {
  const root = fixture(t, files);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=.git/disabled-hooks', ...args], { cwd: root });
  git('init', '-b', 'main');
  git('add', '.');
  git('commit', '-m', 'base');
  return { root, git };
}

test('entropy scanner reports all six metrics and canonicalizes overlapping import cycles', (t) => {
  const root = fixture(t, {
    'big.py': 'pass\n'.repeat(9), 'medium.go': '\n'.repeat(8), 'threshold.rs': '\n'.repeat(7),
    'src/a.ts': "import{feature}from './feature';\nexport { value } from './c.js';\nimport './Card.vue';\n",
    'src/c.js': "const a = require('./a');\nconst value = 1;\n",
    'src/feature/index.ts': "export * from '../c';\n",
    'src/Card.vue': "<!-- <script>import '../../../fake'</script> -->\n<script setup>\nconst a = import('../src/a');\n</script>",
    'src/nested/deep/main.ts': "/* import '../../../../fake';\n*/\nimport\n  '../../../src/a';\n",
    'src/stale.ts': 'export const stale = true;\n',
    ...sameContent('pass\n', 'one/utils.py', 'two/utils.py', 'three/utils.py',
      'model/record.py', 'model/record_v2.py', 'model/recordLegacy.py', 'tests/model/record.py', 'tests/model/recordNew.py'),
    'target/skipped.py': 'pass\n'.repeat(100),
  });

  const report = scanEntropy(root, { largeFileLines: 7, top: 1 });
  assert.equal(report.filesScanned, 17);
  assert.deepEqual(report.summary, {
    largeFiles: 2, circularDependencies: 3, parallelSuffixClusters: 1,
    duplicateBasenames: 1, deepRelativeImports: 1, unreferencedCandidates: 1,
  });
  assert.deepEqual(report.largeFiles, [{ file: 'big.py', lines: 9 }]);
  assert.deepEqual(scanEntropy(root, { largeFileLines: 7 }).largeFiles,
    [{ file: 'big.py', lines: 9 }, { file: 'medium.go', lines: 8 }]);
  assert.deepEqual(new Set(report.circularDependencies.map((cycle) => cycle.join(' → '))), new Set([
    'src/a.ts → src/feature/index.ts → src/c.js → src/a.ts',
    'src/a.ts → src/c.js → src/a.ts',
    'src/Card.vue → src/a.ts → src/Card.vue',
  ]));
  assert.deepEqual(report.parallelSuffixClusters, [{
    dir: 'model', stem: 'record', files: ['model/record_v2.py', 'model/record.py', 'model/recordLegacy.py'].sort((a, b) => a.localeCompare(b)),
  }]);
  assert.deepEqual(report.duplicateBasenames,
    [{ basename: 'utils', count: 3, files: ['one/utils.py', 'three/utils.py', 'two/utils.py'] }]);
  assert.deepEqual(report.deepRelativeImports, [{ file: 'src/nested/deep/main.ts', line: 3, specifier: '../../../src/a' }]);
  assert.deepEqual(report.unreferencedCandidates, ['src/stale.ts']);
});

test('entropy scanner leaves an acyclic repo with normal imports free of hotspots', (t) => {
  const root = fixture(t, {
    'main.ts': "import './src/View.svelte';\nimport { value } from './src/lib';\n",
    'src/View.svelte': "<script lang=\"ts\">\nimport type { Model } from './model';\n</script>\n<p>import '../../../ignored'</p>",
    'src/model.ts': [
      '// import "./View.svelte";',
      '/* export * from "../../../../ignore"; */',
      'const message = "import \'./View.svelte\'";',
      'const defer = (suffix) => import("../../../dynamic/" + suffix);',
      'export type Model = { value: string };',
    ].join('\n'),
    'src/lib/index.ts': "export { value } from './value.js';",
    'src/lib/value.ts': 'export const value = 42;',
    'src/lib/value.d.ts': 'export declare const value: number;',
    ...sameContent('export {};', 'tests/model.spec.ts', 'src/model.test.ts', 'vite.config.ts',
      'app/unused-by-import.ts', 'scripts/build.mjs'),
    'src/ambient.d.ts': 'declare const value: number;',
    '.venv/not-scanned.py': 'pass\n'.repeat(500),
  });
  const report = scanEntropy(root);
  assert.equal(report.filesScanned, 12);
  assert.deepEqual(report.summary, {
    largeFiles: 0, circularDependencies: 0, parallelSuffixClusters: 0,
    duplicateBasenames: 0, deepRelativeImports: 0, unreferencedCandidates: 0,
  });
});

test('entropy scanner substitutes explicit ESM extensions in TypeScript order', (t) => {
  const root = fixture(t, {
    'main.ts': [
      './b.js', './view.jsx', './esm.mjs', './common.cjs', './direct.mts', './direct.cts', './component.vue',
      './directory.js', './directory.ts', './typed.js', './extensionless', './literal.js',
    ].map((specifier) => `import '${specifier}';`).join('\n'),
    'b.ts': "import './main'; import './other';",
    'other.ts': "import './b.mjs';",
    'component.vue': "<script>import './main';</script>",
    ...sameContent("import './main';", 'b.tsx', 'b.js', 'view.ts', 'view.tsx', 'view.jsx', 'esm.mts', 'esm.mjs',
      'common.cts', 'common.cjs', 'direct.mts', 'direct.cts', 'component.vue.ts', 'typed.tsx', 'literal.js'),
    ...sameContent("import '../main';", 'directory.js/index.ts', 'directory.ts/index.ts', 'extensionless/index.mts'),
  });
  const { circularDependencies } = scanEntropy(root);
  assert.deepEqual(circularDependencies.map(([first, second]) => first === 'main.ts' ? second : first).sort(), [
    'b.ts', 'common.cts', 'component.vue', 'direct.cts', 'direct.mts', 'esm.mts', 'extensionless/index.mts',
    'literal.js', 'typed.tsx', 'view.tsx',
  ]);
});

test('entropy scanner ignores empty suffix stems across directories', (t) => {
  const root = fixture(t, sameContent('export {};', 'pkg/New.ts', 'pkg/Old.ts', 'pkg.ts', 'pkg/item.ts', 'pkg/itemNew.ts'));
  assert.deepEqual(scanEntropy(root).parallelSuffixClusters,
    [{ dir: 'pkg', stem: 'item', files: ['pkg/item.ts', 'pkg/itemNew.ts'] }]);
});

test('entropy CLI reports full counts and capped lists, with a lower bound for cycles', (t) => {
  const files = {};
  for (let index = 0; index < 32; index += 1) {
    files[`cycle-${index}.ts`] = `import './cycle-${index}';\nimport '../../../missing';\n`;
    files[`orphan-${index}.ts`] = 'export {};';
  }
  const root = fixture(t, files);
  const options = ['--large-file-lines', '1', '--top', '2'];
  const report = jsonReport(root, 0, ...options);
  assert.deepEqual(report.summary, {
    largeFiles: 32, circularDependencies: 31, parallelSuffixClusters: 0,
    duplicateBasenames: 0, deepRelativeImports: 32, unreferencedCandidates: 32,
  });
  assert.deepEqual(report.truncated, {
    largeFiles: true, circularDependencies: true, deepRelativeImports: true, unreferencedCandidates: true,
  });
  for (const metric of Object.keys(report.truncated)) {
    assert.equal(report[metric].length, metric === 'largeFiles' ? 2 : 30, metric);
  }
  const markdown = entropyCli(root, ...options);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /Large files \| 32 \(showing 2 of 32\)/);
  assert.match(markdown.stdout, /Circular dependencies \| ≥31 \(capped at 30\+\)/);
  assert.equal([...markdown.stdout.matchAll(/\(showing 30 of 32\)/g)].length, 2);

  for (const file of ['cycle-30.ts', 'cycle-31.ts', 'orphan-30.ts', 'orphan-31.ts']) fs.unlinkSync(path.join(root, file));
  assert.deepEqual(scanEntropy(root, { largeFileLines: 1, top: 30 }).truncated, {
    largeFiles: false, circularDependencies: false, deepRelativeImports: false, unreferencedCandidates: false,
  });
});

test('both CLIs return clean JSON through a symlink and reject invalid targets', async (t) => {
  const root = fixture(t, {
    'a.css': '.button { transition: all 250ms; }',
    'b.css': '.button { transition: opacity 200ms; }',
    'index.ts': 'export {};\nexport const value = 42;\n',
  });
  const cases = [
    [uxScript, ['--max-files', '1'], scanUxMotion(root, { maxFiles: 1 })],
    [entropyScript, ['--large-file-lines', '1', '--top', '1'], scanEntropy(root, { largeFileLines: 1, top: 1 })],
  ];
  for (const [script, options, expected] of cases) {
    await t.test(path.basename(script), (linkTest) => {
      const alias = path.join(root, `link-${path.basename(script)}`);
      try {
        fs.symlinkSync(script, alias);
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
        return linkTest.skip('Windows symlink creation requires additional privileges');
      }
      const result = spawnSync(process.execPath, [alias, '--json', ...options], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report, expected);
      if (script === uxScript) assert.equal(report.truncated, true);
    });

    for (const target of [path.join(root, 'missing'), path.join(root, 'a.css')]) {
      const invalid = spawnSync(process.execPath, [script, target, '--json'], { encoding: 'utf8' });
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stdout, '');
      assert.match(invalid.stderr, /^Not a directory: .*\n$/);
    }
  }
});

test('Markdown CLI reports group UX findings and qualify unreferenced candidates', (t) => {
  const root = fixture(t, {
    'motion.html': '<div class=transition-all></div>\n'.repeat(22),
    'orphan.ts': 'export const orphan = true;',
  });
  const ux = spawnSync(process.execPath, [uxScript, root], { encoding: 'utf8' });
  assert.equal(ux.status, 0, ux.stderr);
  assert.match(ux.stdout, /\| transition-all \| 22 \|/);
  assert.match(ux.stdout, /Static findings \(including 0 findings\) are baseline leads/);
  assert.equal([...ux.stdout.matchAll(/`motion\.html:\d+`/g)].length, 20);
  assert.match(ux.stdout, /\.\.\. and 2 more/);
  assert.equal(scanUxMotion(root, { maxFiles: 1 }).truncated, false);
  const capped = spawnSync(process.execPath, [uxScript, root, '--max-files', '0'], { encoding: 'utf8' });
  assert.equal(capped.status, 0, capped.stderr);
  assert.match(capped.stdout, /Warning:\*\* Scan truncated at the file limit/);

  const entropy = spawnSync(process.execPath, [entropyScript, root], { encoding: 'utf8' });
  assert.equal(entropy.status, 0, entropy.stderr);
  assert.match(entropy.stdout, /## Unreferenced candidates \(verify against dynamic imports\)\n- `orphan\.ts`/);
});

test('baseline creation records every cycle edge and debt entry before display caps and creates parent directories', (t) => {
  const root = fixture(t, {
    ...Object.fromEntries(Array.from({ length: 32 }, (_, index) => [
      'cycle-' + index + '.ts', "import './cycle-" + index + "';\nimport './cycle-" +
        ((index + 1) % 32) + "';\nimport '../../../missing';\n",
    ])),
    'cycle-z.ts': "// bridge\nimport './cycle-z';\nimport './cycle-0';\nimport './orphan';\n",
    'orphan.ts': 'export {};', 'unreferenced.ts': 'export {};',
    ...sameContent('', 'model/item.py', 'model/itemV2.py', 'one/utils.py', 'two/utils.py', 'three/utils.py'),
  });
  const report = jsonReport(root, 0, '--write-baseline', '.craft/debt.json', '--large-file-lines', '3', '--top', '0');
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
  for (const flag of ['--baseline', '--write-baseline']) {
    const report = jsonReport(root, 2, flag, baseline, '--top', '0');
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

const incremental = ['--changed-since', 'HEAD', '--fail-on-threshold', '--large-file-lines', '500'];
for (const action of ['delete', 'rename']) {
  test(`changed-since blocks an unchanged import redirected by ${action}`, (t) => {
    const { root, git } = repository(t, {
      'a.js': "require('./b')", 'b.js': 'module.exports = 1;', 'b/index.js': "require('../a')",
    });
    assert.deepEqual(scanEntropy(root).circularDependencies, []);
    if (action === 'delete') fs.unlinkSync(path.join(root, 'b.js'));
    else git('mv', 'b.js', 'moved.js');
    const report = jsonReport(root, 2, ...incremental);
    assert.deepEqual(report.changedSince.files, [action === 'delete' ? 'b.js' : 'moved.js']);
    assert.deepEqual(report.circularDependencies, [['a.js', 'b/index.js', 'a.js']]);
    assert.deepEqual(report.thresholdGate.violations, [{ rule: 'cycle-edge', from: 'a.js', to: 'b/index.js' }]);
  });
}

test('changed-since ignores lower-priority deletions and imports that swap targets without adding a cycle edge', (t) => {
  const { root, git } = repository(t, {
    'a.js': "require('./b')", 'b.ts': "require('./a')", 'b.js': '',
    'x.js': "require('./y'); require('./y.mjs')", 'y.mjs': "require('./x')", 'y.mts': 'export {};',
  });
  fs.unlinkSync(path.join(root, 'b.js'));
  git('mv', 'y.mts', 'y.ts');
  const cycles = [['a.js', 'b.ts', 'a.js'], ['x.js', 'y.mjs', 'x.js']];
  assert.deepEqual(jsonReport(root, 0, ...incremental).circularDependencies, cycles);
});

const oversizedSource = 'run();\n'.repeat(550);
test('only generated comment headers and filenames exempt oversized files from size and directory totals', (t) => {
  const root = fixture(t, {
    'view.ts': 'import { Api } from "@generated/api";\n' + oversizedSource,
    'other.ts': 'export * from "@generated/api";\nconst tag = "@generated";\n' + oversizedSource,
    'template.ts': 'const text = `\n// @generated\n`;\n' + oversizedSource,
    'client.ts': '// @generated\n' + oversizedSource, 'api.generated.ts': oversizedSource,
  });
  const { thresholdGate, directoryTotals } = jsonReport(root, 2, '--fail-on-threshold', '--large-file-lines', '500');
  assert.deepEqual(thresholdGate.violations.map((v) => v.file), ['template.ts', 'other.ts', 'view.ts']);
  assert.deepEqual(thresholdGate.exemptedFiles, ['client.ts', 'api.generated.ts'].map((file) => ({ file, reason: 'generated' })));
  assert.deepEqual(directoryTotals, [{ dir: '.', files: 3, lines: 1656 }]);
});

test('craft-exempt large-file header requires a real leading comment reason in lines 1-5, stays in totals/compression/baseline, and never exempts cycles', (t) => {
  const root = fixture(t, {
    'parser.ts': '// craft-exempt: large-file (one parser (AST) for this grammar)\n' + oversizedSource,
    'line5.ts': '\n\n\n\n// craft-exempt: large-file (exactly line 5)\n' + oversizedSource,
    'bom.ts': '\uFEFF/*\n * craft-exempt: large-file (multiline block with BOM)\n */\n' + oversizedSource,
    'script.py': '#!/usr/bin/env python3\n# craft-exempt: large-file (cohesive cli parser)\n' + 'pass\n'.repeat(550),
    'valid.vue': '<!-- craft-exempt: large-file (cohesive template shell) -->\n<template></template>\n' + oversizedSource,
    'nested.rs': '/* outer /* inner */\n * craft-exempt: large-file (rust nested block comment)\n */\npub fn f() {}\n' + oversizedSource,
    'tokens.css': '/* craft-exempt: large-file (complete design token sheet) */\n' + 'a {}\n'.repeat(550),
    'blank.ts': '// craft-exempt: large-file (   )\n' + oversizedSource,
    'literal.ts': 'const note = `\n// craft-exempt: large-file (fake literal)\n`;\n' + oversizedSource,
    'private-field.js': 'class Page {\n  #example = `\n// craft-exempt: large-file (demo)\n`;\n}\n' + oversizedSource,
    'vue-pre.vue': '<template><pre>\n<!-- craft-exempt: large-file (demo) -->\n</pre></template>\n' + oversizedSource,
    'vue-abrupt.vue': '<!-->\n<script>\nconst s = `\ncraft-exempt: large-file (abrupt)\n`;\n</script>\n<!-- end -->\n' + oversizedSource,
    'vue-bang.vue': '<!-- hi --!>\n<script>\nconst s = `\ncraft-exempt: large-file (bang)\n`;\n</script>\n<!-- end -->\n' + oversizedSource,
    'multiline.js': '// craft-exempt:\nlarge-file (demo)\n' + oversizedSource,
    'cross-block.js': '/* craft-exempt: large-file ( */ run()\n' + oversizedSource,
    'trailing.ts': '// craft-exempt: large-file (a) (b)\n' + oversizedSource,
    'wrong-comment.js': '# craft-exempt: large-file (not js comment)\n' + oversizedSource,
    'rust-attr.rs': '#![doc = r#"\n// craft-exempt: large-file (rust doc attr)\n"#]\nfn main() {}\n' + oversizedSource,
    'rust-attr-comment.rs': '#!/* c */[doc = r#"\n// craft-exempt: large-file (rust comment attr)\n"#]\npub fn f() {}\n' + oversizedSource,
    'rust-attr-ff.rs': '#!\f[doc = r#"\n// craft-exempt: large-file (rust ff attr)\n"#]\npub fn f() {}\n' + oversizedSource,
    'scss-ff.scss': '// intro\f$s: "\n// craft-exempt: large-file (scss ff)\n";\n' + 'a {}\n'.repeat(550),
    'ls-sep.js': '// intro\u2028const example = `\n// craft-exempt: large-file (line sep)\n`;\n' + oversizedSource,
    'cr-sep.js': '// intro\rconst example = `\n// craft-exempt: large-file (cr sep)\n`;\n' + oversizedSource,
    'late.ts': '\n'.repeat(5) + '// craft-exempt: large-file (line 6 too late)\n' + oversizedSource,
    'dense-exempt.ts': '// craft-exempt: large-file (dense cohesive table)\n' + 'first(); second(); third();\n'.repeat(550),
    'cycle-a.ts': '// craft-exempt: large-file (cohesive)\nimport "./cycle-b";\n' + oversizedSource,
    'cycle-b.ts': 'import "./cycle-a";\n',
  });
  const { thresholdGate, directoryTotals, compressedLines } = jsonReport(
    root, 2, '--fail-on-threshold', '--large-file-lines', '500', '--max-style-lines', '500',
  );
  assert.deepEqual(
    thresholdGate.violations.filter((v) => v.rule !== 'cycle-edge').map((v) => v.file).sort(),
    [
      'blank.ts', 'cr-sep.js', 'cross-block.js', 'late.ts', 'literal.ts', 'ls-sep.js',
      'multiline.js', 'private-field.js', 'rust-attr-comment.rs', 'rust-attr-ff.rs', 'rust-attr.rs',
      'scss-ff.scss', 'trailing.ts', 'vue-abrupt.vue', 'vue-bang.vue', 'vue-pre.vue', 'wrong-comment.js',
    ],
  );
  assert.deepEqual(
    thresholdGate.violations.filter((v) => v.rule === 'cycle-edge'),
    [{ rule: 'cycle-edge', from: 'cycle-a.ts', to: 'cycle-b.ts' }, { rule: 'cycle-edge', from: 'cycle-b.ts', to: 'cycle-a.ts' }],
  );
  assert.deepEqual(thresholdGate.exemptedFiles, [
    { file: 'line5.ts', reason: 'cohesive: exactly line 5' },
    { file: 'nested.rs', reason: 'cohesive: rust nested block comment' },
    { file: 'bom.ts', reason: 'cohesive: multiline block with BOM' },
    { file: 'cycle-a.ts', reason: 'cohesive: cohesive' },
    { file: 'script.py', reason: 'cohesive: cohesive cli parser' },
    { file: 'valid.vue', reason: 'cohesive: cohesive template shell' },
    { file: 'dense-exempt.ts', reason: 'cohesive: dense cohesive table' },
    { file: 'parser.ts', reason: 'cohesive: one parser (AST) for this grammar' },
    { file: 'tokens.css', reason: 'cohesive: complete design token sheet' },
  ]);
  // Hand-written cohesive exemptions remain counted in directory totals (exact files & lines) and compressedLines.
  assert.equal(directoryTotals[0].files, 27);
  assert.equal(
    directoryTotals[0].lines,
    551 + 555 + 553 + 552 + 552 + 554 + 551 + 551 + 553 + 555 + 553 + 557 + 557
    + 552 + 551 + 551 + 551 + 554 + 554 + 554 + 553 + 553 + 553 + 556 + 551 + 552 + 1,
  );
  assert.ok(compressedLines.some((item) => item.file === 'dense-exempt.ts'));

  // Acyclic repo with only cohesive-exempted oversized files passes thresholdGate cleanly (exit 0),
  // while v1 baseline ratchet still tracks all managed source files independently.
  const cleanRoot = fixture(t, {
    'parser.ts': '// craft-exempt: large-file (single-responsibility protocol parser)\n' + oversizedSource,
    'tokens.css': '/* craft-exempt: large-file (complete design token sheet) */\n' + 'a {}\n'.repeat(550),
  });
  const passReport = jsonReport(
    cleanRoot, 0, '--fail-on-threshold', '--large-file-lines', '500', '--max-style-lines', '500',
  );
  assert.equal(passReport.thresholdGate.status, 'pass');
  assert.deepEqual(passReport.thresholdGate.violations, []);
  assert.equal(passReport.thresholdGate.exemptedCount, 2);

  const baselinePath = path.join(cleanRoot, '.craft-baseline.json');
  fs.writeFileSync(baselinePath, JSON.stringify({ formatVersion: 1, policyVersion: 1, largeFileLines: 500, entries: [] }));
  const ratchetReport = jsonReport(cleanRoot, 2, '--baseline', baselinePath);
  assert.equal(ratchetReport.ratchet.status, 'regressed');
  assert.ok(ratchetReport.ratchet.new.some((entry) => entry.rule === 'large-file' && entry.key[0] === 'parser.ts'));

  // Incremental changed-since: adding cohesive exemption allows growth, removing it forfeits size credit.
  const { root: incRoot } = repository(t, {
    'grow.ts': 'run();\n'.repeat(520),
    'drop.ts': '// craft-exempt: large-file (cohesive)\n' + 'run();\n'.repeat(520),
  });
  fs.writeFileSync(path.join(incRoot, 'grow.ts'), '// craft-exempt: large-file (cohesive parser)\n' + 'run();\n'.repeat(560));
  fs.writeFileSync(path.join(incRoot, 'drop.ts'), 'run();\n'.repeat(510));
  const incReport = jsonReport(incRoot, 2, ...incremental);
  assert.deepEqual(incReport.thresholdGate.violations.map((v) => v.file), ['drop.ts']);
  assert.deepEqual(incReport.thresholdGate.exemptedFiles, [{ file: 'grow.ts', reason: 'cohesive: cohesive parser' }]);
});

test('changed-since grants size credit only to previously managed, non-exempt files of the same kind', (t) => {
  const { root, git } = repository(t, {
    'api.ts': '// @generated\n' + oversizedSource, 'old.test.ts': oversizedSource, 'old.css': 'a {}\n'.repeat(550),
    'old.ts': 'work();\n'.repeat(550), 'theme.generated.css': 'b {}\n'.repeat(550),
  });
  fs.writeFileSync(path.join(root, 'api.ts'), oversizedSource);
  git('mv', 'old.test.ts', 'app.ts');
  git('mv', 'old.css', 'style.ts');
  git('mv', 'old.ts', 'moved.ts');
  git('mv', 'theme.generated.css', 'theme.css');
  const { thresholdGate } = jsonReport(root, 2, ...incremental);
  assert.deepEqual(thresholdGate.violations.map((v) => v.file), ['api.ts', 'app.ts', 'style.ts', 'theme.css']);
});

test('styles have separate limits and counts, directory totals combine direct hand-written files', (t) => {
  const root = fixture(t, {
    'ui/a.css': '\n'.repeat(501), 'ui/b.scss': '\n'.repeat(502), 'ui/c.less': '\n'.repeat(500),
    'ui/main.ts': '\n'.repeat(400), 'ui/model.d.ts': 'type T = 1;', 'ui/sub/x.js': 'run();',
    'ui/main.spec.js': 'test();', 'ui/api.generated.ts': 'run();', 'ui/theme.css': '/* @generated */',
    'tests/test.less': 'body {}', 'dist/built.css': '\n'.repeat(900), 'lib.rs': '\n'.repeat(401),
  });
  const report = scanEntropy(root);
  assert.equal(report.filesScanned, 6);
  assert.equal(report.styleFilesScanned, 5);
  assert.deepEqual(report.largeFiles, [{ file: 'lib.rs', lines: 401 }]);
  assert.deepEqual(report.largeStyleFiles, [{ file: 'ui/b.scss', lines: 502 }, { file: 'ui/a.css', lines: 501 }]);
  assert.deepEqual(report.directoryTotals, [
    { dir: 'ui', files: 5, lines: 1904 }, { dir: '.', files: 1, lines: 401 }, { dir: 'ui/sub', files: 1, lines: 1 },
  ]);
  const limited = jsonReport(root, 2, '--max-style-lines', '499', '--top', '1', '--fail-on-threshold');
  assert.deepEqual(limited.directoryTotals, report.directoryTotals.slice(0, 1));
  assert.deepEqual(limited.largeStyleFiles, report.largeStyleFiles.slice(0, 1));
  assert.equal(limited.largeStyleFileCount, 3);
  assert.deepEqual(limited.thresholdGate.violations.map((v) => v.file), ['lib.rs', 'ui/b.scss', 'ui/a.css', 'ui/c.less']);
  assert.equal(entropyCli(root, '--max-style-lines', '-1').status, 1);
  fs.writeFileSync(path.join(root, 'late.ts'), '\n'.repeat(5) + '// @generated\n' + '\n'.repeat(395));
  const gated = scanEntropy(root, { failOnThreshold: true, top: 0 });
  assert.ok(gated.thresholdGate.violations.some((v) => v.file === 'late.ts'));
  assert.equal(gated.thresholds.maxStyleLines, 500);
});

test('compressed lines are advisory and ignore loops, literals, comments, markup and excluded files', (t) => {
  const packed = 'first(); second(); third();\n'.repeat(280);
  const text = 'a;b;c;'.repeat(100);
  const root = fixture(t, {
    'dense.ts': packed, 'short.ts': packed.slice(packed.indexOf('\n') + 1), 'app.min.js': packed, 'theme.css': packed,
    'tests/app.ts': packed, 'client.generated.js': packed, 'model.ts': '// @generated\n' + packed,
    'long.js': ('compute(' + 'value + '.repeat(35) + '0);\n').repeat(280),
    'normal.ts': 'run();\n'.repeat(280), 'loop.js': 'for (let i = init(); i < limit(); i++) run(i);\n'.repeat(280),
    'literals.js': (`print("${text}"); // ${text}\nprint(\`${text}\`); /* ${text} */\n`).repeat(140),
    'pattern.ts': 'const ok = /[;/]+;/.test(value);\n'.repeat(280),
    'types.ts': 'interface Example { first: string; last: string; }\n'.repeat(280),
    'view.vue': '<script>run();</script>\n<style>\n' + packed + '</style>',
  });
  const { compressedLines, thresholdGate } = jsonReport(root, 0, '--fail-on-threshold');
  assert.equal(thresholdGate.status, 'pass');
  assert.deepEqual(compressedLines[0].sampleLines, [1, 2, 3]);
  assert.deepEqual(compressedLines.map(({ file, multiStatementLines, longLines }) => [file, multiStatementLines, longLines]),
    [['dense.ts', 280, 0], ['long.js', 0, 280]]);
  assert.match(entropyCli(root).stdout, /Compressed lines \(Advisory\)/);
});
