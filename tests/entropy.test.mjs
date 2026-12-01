import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanEntropy } from '../skills/craft-architecture/scripts/scan-entropy.mjs';
import { scanUxMotion } from '../skills/craft-ux-motion/scripts/scan-ux-motion.mjs';

const uxScript = fileURLToPath(new URL('../skills/craft-ux-motion/scripts/scan-ux-motion.mjs', import.meta.url));
const entropyScript = fileURLToPath(new URL('../skills/craft-architecture/scripts/scan-entropy.mjs', import.meta.url));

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

test('entropy scanner reports all six metrics and canonicalizes overlapping import cycles', (t) => {
  const root = fixture(t, {
    'big.py': 'pass\n'.repeat(9),
    'medium.go': '\n'.repeat(8),
    'threshold.rs': '\n'.repeat(7),
    'src/a.ts': "import{feature}from './feature';\nexport { value } from './c.js';\nimport './Card.vue';\n",
    'src/c.js': "const a = require('./a');\nconst value = 1;\n",
    'src/feature/index.ts': "export * from '../c';\n",
    'src/Card.vue': "<!-- <script>import '../../../fake'</script> -->\n<script setup>\nconst a = import('../src/a');\n</script>",
    'src/nested/deep/main.ts': "/* import '../../../../fake';\n*/\nimport\n  '../../../src/a';\n",
    'src/stale.ts': 'export const stale = true;\n',
    'one/utils.py': 'pass\n',
    'two/utils.py': 'pass\n',
    'three/utils.py': 'pass\n',
    'model/record.py': 'pass\n',
    'model/record_v2.py': 'pass\n',
    'model/recordLegacy.py': 'pass\n',
    'tests/model/record.py': 'pass\n',
    'tests/model/recordNew.py': 'pass\n',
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
    'tests/model.spec.ts': 'export {};',
    'src/model.test.ts': 'export {};',
    'vite.config.ts': 'export {};',
    'src/ambient.d.ts': 'declare const value: number;',
    'app/unused-by-import.ts': 'export {};',
    'scripts/build.mjs': 'export {};',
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
    'b.tsx': "import './main';",
    'b.js': "import './main';",
    'other.ts': "import './b.mjs';",
    'view.ts': "import './main';",
    'view.tsx': "import './main';",
    'view.jsx': "import './main';",
    'esm.mts': "import './main';",
    'esm.mjs': "import './main';",
    'common.cts': "import './main';",
    'common.cjs': "import './main';",
    'direct.mts': "import './main';",
    'direct.cts': "import './main';",
    'component.vue': "<script>import './main';</script>",
    'component.vue.ts': "import './main';",
    'directory.js/index.ts': "import '../main';",
    'directory.ts/index.ts': "import '../main';",
    'typed.tsx': "import './main';",
    'extensionless/index.mts': "import '../main';",
    'literal.js': "import './main';",
  });
  const { circularDependencies } = scanEntropy(root);
  assert.deepEqual(circularDependencies.map(([first, second]) => first === 'main.ts' ? second : first).sort(), [
    'b.ts', 'common.cts', 'component.vue', 'direct.cts', 'direct.mts', 'esm.mts', 'extensionless/index.mts',
    'literal.js', 'typed.tsx', 'view.tsx',
  ]);
});

test('entropy scanner ignores empty suffix stems across directories', (t) => {
  const root = fixture(t, {
    'pkg/New.ts': 'export {};',
    'pkg/Old.ts': 'export {};',
    'pkg.ts': 'export {};',
    'pkg/item.ts': 'export {};',
    'pkg/itemNew.ts': 'export {};',
  });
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
  const options = [entropyScript, root, '--large-file-lines', '1', '--top', '2'];
  const json = spawnSync(process.execPath, [...options, '--json'], { encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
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
  const markdown = spawnSync(process.execPath, options, { encoding: 'utf8' });
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /Large files \| 32 \(showing 2 of 32\)/);
  assert.match(markdown.stdout, /Circular dependencies \| ≥31 \(capped at 30\+\)/);
  assert.equal([...markdown.stdout.matchAll(/\(showing 30 of 32\)/g)].length, 2);

  for (const file of ['cycle-30.ts', 'cycle-31.ts', 'orphan-30.ts', 'orphan-31.ts']) fs.unlinkSync(path.join(root, file));
  assert.deepEqual(scanEntropy(root, { largeFileLines: 1, top: 30 }).truncated, {
    largeFiles: false, circularDependencies: false, deepRelativeImports: false, unreferencedCandidates: false,
  });
});

test('both CLIs return clean JSON through a symlink and reject invalid targets', (t) => {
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
    const alias = path.join(root, `link-${path.basename(script)}`);
    fs.symlinkSync(script, alias);
    const result = spawnSync(process.execPath, [alias, '--json', ...options], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report, expected);
    if (script === uxScript) assert.equal(report.truncated, true);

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
