import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanUxMotion } from '../skills/craft-ux-motion/scripts/scan-ux-motion.mjs';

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

test('UX scanner distinguishes active motion and reduced-motion checks from strings', (t) => {
  const root = fixture(t, {
    'panel.css': [
      '.panel { transition: none; animation: none; transition-property: none !important; }',
      '.panel::after { content: "prefers-reduced-motion"; }',
      '.panel::before { content: "@media (prefers-reduced-motion: reduce)"; }',
    ].join('\n'),
    'example.tsx': [
      "const example = 'transition: all 200ms';",
      'const markup = \'<div style="transition: all 200ms" />\';',
      "const reduced = 'useReducedMotion() motion-reduce:transition-none';",
    ].join('\n'),
  });
  assert.deepEqual(scanUxMotion(root).findings, []);

  fs.appendFileSync(path.join(root, 'panel.css'), '\n.panel { transition: opacity 200ms; }');
  assert.deepEqual(scanUxMotion(root).summary.byRule, { 'missing-reduced-motion': 1 });

  const reducedChecks = [
    ['check.html', '<style>@media (prefers-reduced-motion: reduce) { .panel { transition: none; } }</style>'],
    ['check.tsx', 'const reduce = useReducedMotion();'],
    ['check.tsx', 'const panel = <div className={cn("motion-reduce:transition-none")} />;'],
  ];
  for (const [name, source] of reducedChecks) {
    const check = path.join(root, name);
    fs.writeFileSync(check, source);
    assert.deepEqual(scanUxMotion(root).findings, [], source);
    fs.unlinkSync(check);
  }
});

test('UX scanner detects implicit transition-all and class literals at their source lines', (t) => {
  const root = fixture(t, {
    'rules.css': [
      '.a { transition: 200ms ease; }',
      '.b { transition: opacity 200ms, 100ms steps(2, end) 50ms; }',
      '.c { transition: .2s cubic-bezier(0.1, 0, 1, 1) !important; }',
      '.d { transition: opacity 200ms ease, color 100ms; }',
      '.e { transition: none; transition-property: opacity; }',
    ].join('\n'),
    'panel.tsx': [
      '<div className={clsx("transition-all", ready && "opacity-100")} />',
      '<div className={classNames({ "hover:!transition-all": ready, "transition-allow": false })} />',
      '<div style={{ transition: "200ms ease", transitionProperty: "opacity" }} />',
    ].join('\n'),
    'panel.vue': '<div :class="{ \'transition-all\': ready }"></div>\n<style scoped>\n.a { transition: 200ms ease; }\n</style>',
    'panel.svelte': '<style>\n.a { transition: 200ms ease; }\n</style>',
    'panel.html': '<div style="transition: 200ms ease"></div>\n<style>.a { transition: 200ms ease; }</style>',
  });
  const locations = scanUxMotion(root).findings.filter(({ rule }) => rule === 'transition-all')
    .map(({ file, line }) => [file, line]);
  assert.deepEqual(locations, [
    ['panel.html', 1], ['panel.html', 2], ['panel.svelte', 2], ['panel.tsx', 1], ['panel.tsx', 2],
    ['panel.tsx', 3], ['panel.vue', 1], ['panel.vue', 3], ['rules.css', 1], ['rules.css', 2], ['rules.css', 3],
  ]);
});

test('UX scanner checks long icon-only buttons and requires nonempty labels', (t) => {
  const root = fixture(t, {
    'buttons.tsx': [
      'import { X, Menu as Hamburger } from "lucide-react";',
      'import { Logo } from "./brand";',
      '<button>',
      '  <svg>',
      ...Array(9).fill('    <path />'),
      '  </svg>',
      '</button>',
      '<button aria-label=""><CloseIcon /></button>',
      '<button aria-label="   "><CloseIcon /></button>',
      '<button aria-label={undefined}><CloseIcon /></button>',
      '<button aria-label={null}><CloseIcon /></button>',
      '<button aria-label={false}><CloseIcon /></button>',
      '<button title=""><X /></button>',
      '<button><X /></button>',
      '<button><Hamburger /></button>',
      '<button aria-label={label}><X /></button>',
      '<button title="Menu"><Hamburger /></button>',
      '<button><Logo /></button>',
      '<button><X />Close</button>',
    ].join('\n'),
  });
  assert.deepEqual(scanUxMotion(root).findings.map(({ rule, line }) => [rule, line]),
    [3, 16, 17, 18, 19, 20, 21, 22, 23].map((line) => ['icon-button-missing-label', line]));
});

test('UX scanner deduplicates equivalent durations and counts fractional milliseconds', (t) => {
  const root = fixture(t, {
    'motion.css': ['100ms', '0.1s', '.10s', '0100ms'].map((duration, index) =>
      `.motion-${index} { transition: opacity ${duration} cubic-bezier(0.${index}, 0, 1, 1); }`).join('\n'),
  });
  const tokens = () => scanUxMotion(root).findings.find(({ rule }) => rule === 'ad-hoc-motion-tokens');
  assert.match(tokens().detail, /1 durations \(100ms\)/);

  fs.writeFileSync(path.join(root, 'motion.css'), ['.5ms', '1.5ms', '2.5ms', '3.5ms', '4.5ms', '5.5ms', '0.0005s']
    .map((duration) => `.motion { transition: opacity ${duration}; }`).join('\n'));
  assert.match(tokens().detail, /6 durations \(0\.5ms, 1\.5ms, 2\.5ms, 3\.5ms, 4\.5ms, 5\.5ms\)/);
});
