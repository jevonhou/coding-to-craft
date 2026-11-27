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

test('UX scanner reports all five rules at their source locations or repository level', (t) => {
  const root = fixture(t, {
    'src/motion.css': [
      '/* prefers-reduced-motion',
      '   --duration-fake: 20ms; */',
      '.panel { transition: all 100ms, max-height 200ms, padding .3s; }',
      '.alert { transition-property: top, opacity; transition-duration: 400ms; }',
      '.toast { animation: enter 500ms; transition: opacity .6s; }',
    ].join('\r\n'),
    'src/buttons.tsx': [
      '// motion-reduce:transition-none',
      '<button',
      '  className={"hover:transition-all"}',
      '  onClick={() => close()}>',
      '  {/* Decorative icon */}<CloseIcon />',
      '</button>',
      '<button><i class="icon"></i></button>',
    ].join('\n'),
    'dist/skip.css': '.skip { transition: all 1s; }',
  });

  const report = scanUxMotion(root);
  assert.equal(report.target, path.resolve(root));
  assert.equal(report.filesScanned, 2);
  assert.deepEqual(report.summary, {
    totalFindings: 8,
    byRule: {
      'transition-all': 2,
      'layout-thrashing-transition': 2,
      'missing-reduced-motion': 1,
      'ad-hoc-motion-tokens': 1,
      'icon-button-missing-label': 2,
    },
  });
  const findings = (rule) => report.findings.filter((item) => item.rule === rule);
  const locations = (rule) => findings(rule).map(({ file, line, severity }) => [file, line, severity]);
  assert.deepEqual(locations('transition-all'), [['src/buttons.tsx', 3, 'high'], ['src/motion.css', 3, 'high']]);
  assert.deepEqual(locations('layout-thrashing-transition'), [['src/motion.css', 3, 'high'], ['src/motion.css', 4, 'high']]);
  assert.deepEqual(locations('icon-button-missing-label'), [['src/buttons.tsx', 2, 'medium'], ['src/buttons.tsx', 7, 'medium']]);
  assert.deepEqual(locations('missing-reduced-motion'), [['(repository)', 0, 'medium']]);
  assert.deepEqual(locations('ad-hoc-motion-tokens'), [['(repository)', 0, 'low']]);
  assert.match(findings('layout-thrashing-transition')[0].detail, /max-height, padding/);
  assert.match(findings('transition-all')[1].snippet, /transition: all 100ms/);
  assert.match(findings('ad-hoc-motion-tokens')[0].detail, /6 durations.*400ms/);
});

test('UX scanner applies the easing threshold and recognizes repository-wide token definitions', (t) => {
  const root = fixture(t, {
    'motion.css': [1, 2, 3, 4, 4].map((step) =>
      `.motion-${step} { transition: opacity 100ms cubic-bezier(0.${step}, 0, 1, 1); }`).join('\n'),
    'accessibility.css': '@media (prefers-reduced-motion: reduce) { .motion { transition: none; } }',
  });
  const { findings } = scanUxMotion(root);
  assert.deepEqual(findings.map(({ rule }) => rule), ['ad-hoc-motion-tokens']);
  assert.match(findings[0].detail, /4 easing curves.*cubic-bezier\(0\.4, 0, 1, 1\)/);

  fs.writeFileSync(path.join(root, 'tokens.css'), ':root { --ease-enter: ease-out; }');
  assert.deepEqual(scanUxMotion(root).findings, []);
});

test('UX scanner leaves compositor motion, comments, and labeled or text buttons alone', (t) => {
  const root = fixture(t, {
    'styles/common.scss': [
      '/* .bad { transition: all 1s; } */',
      '// .bad { transition-property: margin; }',
      '.row { background: url(https://assets.example/icon.svg); transition: transform 180ms, opacity 200ms; }',
      '.custom { transition-property: --top-offset, --margin-sm; }',
      '.fallback { transition: var(--motion-transition, opacity 180ms); }',
      '@media (prefers-reduced-motion: reduce) { .row { transition: none; } }',
    ].join('\n'),
    'styles/panel.sass': '.panel\n  transition: transform 180ms,\n    opacity 200ms\n  transition-property: opacity\n',
    'src/panel.tsx': 'const options = { enabled:// transition: all 900ms;\n  true };\n',
    'buttons.html': [
      '<!-- <button class="transition-all"><svg></svg></button> -->',
      '<button aria-label="Close"><svg></svg></button>',
      '<button aria-labelledby="save"><i class="icon"></i></button>',
      '<button title="Delete"><svg></svg></button>',
      '<button class="transition-allow"><svg></svg>Download<svg></svg></button>',
    ].join('\n'),
  });
  assert.deepEqual(scanUxMotion(root).summary, { totalFindings: 0, byRule: {} });
});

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
    largeFiles: 1, circularDependencies: 3, parallelSuffixClusters: 1,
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
    assert.deepEqual(JSON.parse(result.stdout), expected);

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
  assert.equal([...ux.stdout.matchAll(/`motion\.html:\d+`/g)].length, 20);
  assert.match(ux.stdout, /\.\.\. and 2 more/);

  const entropy = spawnSync(process.execPath, [entropyScript, root], { encoding: 'utf8' });
  assert.equal(entropy.status, 0, entropy.stderr);
  assert.match(entropy.stdout, /## Unreferenced candidates \(verify against dynamic imports\)\n- `orphan\.ts`/);
});
