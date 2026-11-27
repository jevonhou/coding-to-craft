import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const extensions = new Set(['.css', '.scss', '.sass', '.less', '.tsx', '.jsx', '.vue', '.svelte', '.html']);
const skippedDirs = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.nuxt',
  '.svelte-kit', '.turbo', 'vendor', '.cache', 'Pods',
]);
const layoutProperties = new Set(['width', 'height', 'max-height', 'top', 'left', 'right', 'bottom', 'margin', 'padding']);

function* sourceFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory() && !skippedDirs.has(entry.name)) yield* sourceFiles(filename);
    if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) yield filename;
  }
}

function stripComments(source) {
  // Keep strings and CSS URLs intact. Mask comments so offsets still match the original text.
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|<!--[\s\S]*?(?:-->|$)|\b(?:url\([^)]*\)|(?:https?|ftp|file):\/\/[^\s<>"'`]+)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`/gi;
  return source.replace(tokens, (token) => (
    /^[/<]/.test(token) ? token.replace(/[^\r\n]/g, ' ') : token
  ));
}

function transitionKeywords(value) {
  const keywords = new Set();
  let depth = 0;
  for (const [token] of value.toLowerCase().matchAll(/[-\w]+|[()]/g)) {
    if (token === '(') depth += 1;
    else if (token === ')') depth -= 1;
    else if (depth === 0) keywords.add(token);
  }
  return keywords;
}

function scanFile(source, file, motion) {
  const code = stripComments(source);
  const matches = [];
  const add = (index, rule, severity, detail) => matches.push({ index, rule, severity, detail });

  if (/(?<![\w-])(?:transition\s*:|animation\s*:|@keyframes\b|(?:transition|animate)-[\w\[])/i.test(code)) {
    motion.present = true;
  }
  if (/\bprefers-reduced-motion\b|\bmotion-reduce:|\buseReducedMotion\b/.test(code)) motion.reduced = true;
  if (/(?<![\w-])--(?:ease|motion|duration)-[\w-]+\s*:|\b(?:motionTokens|EASINGS)\b/.test(code)) {
    motion.centralized = true;
  }

  const unquotedValue = path.posix.extname(file).toLowerCase() === '.sass'
    ? /(?:[^;{}<>"'\r\n,]|,(?:[ \t]*\r?\n)?)+/.source
    : /[^;{}<>"']+/.source;
  const declarations = new RegExp(String.raw`(?<![\w-])(transition(?:-property|-duration|-timing-function)?|animation(?:-duration|-timing-function)?)\s*:\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|(${unquotedValue}))`, 'gi');
  for (const match of code.matchAll(declarations)) {
    const [, property, doubleQuoted, singleQuoted, unquoted] = match;
    const value = doubleQuoted ?? singleQuoted ?? unquoted;
    for (const [literal] of value.matchAll(/(?<![\w.-])(?:\d+ms|\d*\.?\d+s)(?![\w.-])/gi)) {
      motion.durations.add(literal.toLowerCase());
    }
    for (const [curve] of value.matchAll(/\bcubic-bezier\(\s*[+-]?(?:\d*\.)?\d+(?:\s*,\s*[+-]?(?:\d*\.)?\d+){3}\s*\)/gi)) {
      const points = curve.slice(curve.indexOf('(') + 1, -1).split(',').map(Number);
      motion.curves.add(`cubic-bezier(${points.join(', ')})`);
    }
    if (!/^transition(?:-property)?$/i.test(property)) continue;

    const keywords = transitionKeywords(value);
    if (keywords.has('all')) {
      add(match.index, 'transition-all', 'high', 'Name the properties that need to transition.');
    }
    const layout = [...keywords].filter((keyword) => layoutProperties.has(keyword));
    if (layout.length) {
      add(match.index, 'layout-thrashing-transition', 'high', `Transitioning ${layout.join(', ')} can trigger layout each frame.`);
    }
  }

  const classes = /(?<![\w:-])(?:class|className)\s*=\s*(?:(["'])([\s\S]*?)\1|\{\s*(["'`])([\s\S]*?)\3\s*\}|([^\s"'=<>`{}]+))/g;
  for (const match of code.matchAll(classes)) {
    const value = match[2] ?? match[4] ?? match[5];
    const quote = match[1] ?? match[3];
    const valueStart = quote ? match[0].indexOf(quote) + 1 : match[0].length - value.length;
    for (const token of value.matchAll(/\S+/g)) {
      if (/(?:^|:)!?transition-all!?$/.test(token[0])) {
        add(match.index + valueStart + token.index, 'transition-all', 'high', 'Use a utility that targets specific properties.');
      }
    }
  }

  const quoted = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/.source;
  const expressionContent = `(?:${quoted}|[^{}"'\x60])`;
  const expression = String.raw`\{(?:${expressionContent}|\{${expressionContent}*\})*\}`;
  const tagContent = String.raw`(?:${quoted}|${expression}|[^<>"'{}\x60])*`;
  const buttons = new RegExp(String.raw`<button(?=\s|>)(${tagContent})>([\s\S]*?)<\/button\s*>`, 'g');
  const icon = String.raw`(?:<svg\b${tagContent}>[\s\S]*?<\/svg\s*>|<[A-Z]\w*Icon\b${tagContent}\/>|<i\b${tagContent}>\s*<\/i\s*>)`;
  const icons = new RegExp(icon, 'g');
  for (const match of code.matchAll(buttons)) {
    if (match[0].split('\n').length > 8) continue;
    const body = match[2].replace(/\{\s*\}/g, '').trim();
    if (!body || body.replace(icons, '').trim()) continue;
    const attributes = match[1].replace(new RegExp(`${quoted}|${expression}`, 'g'), '');
    if (/\s(?:aria-label|aria-labelledby|title)(?=[\s=]|$)/i.test(attributes)) continue;
    add(match.index, 'icon-button-missing-label', 'medium', 'Give the icon-only button an accessible label.');
  }

  const lines = source.split(/\r?\n/);
  const breaks = source.matchAll(/\n/g);
  let nextBreak = breaks.next().value;
  let line = 1;
  return matches.sort((a, b) => a.index - b.index).map(({ index, ...finding }) => {
    while (nextBreak && nextBreak.index < index) {
      line += 1;
      nextBreak = breaks.next().value;
    }
    return { ...finding, file, line, snippet: lines[line - 1].trim() };
  });
}

export function scanUxMotion(targetDir = '.', { maxFiles = 2000 } = {}) {
  const target = path.resolve(targetDir);
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${target}`);
  }

  const findings = [];
  const motion = { present: false, reduced: false, centralized: false, durations: new Set(), curves: new Set() };
  let filesScanned = 0;
  for (const filename of sourceFiles(target)) {
    if (filesScanned >= maxFiles) break;
    const file = path.relative(target, filename).split(path.sep).join('/');
    for (const finding of scanFile(fs.readFileSync(filename, 'utf8'), file, motion)) findings.push(finding);
    filesScanned += 1;
  }

  const repositoryFinding = (rule, severity, detail) => {
    findings.push({ rule, severity, file: '(repository)', line: 0, snippet: '', detail });
  };
  if (motion.present && !motion.reduced) {
    repositoryFinding('missing-reduced-motion', 'medium', 'Motion is present without a reduced-motion preference check.');
  }
  if (!motion.centralized && (motion.curves.size >= 4 || motion.durations.size >= 6)) {
    const sample = (values) => [...values].slice(0, 6).join(', ') || 'none';
    repositoryFinding('ad-hoc-motion-tokens', 'low',
      `${motion.curves.size} easing curves (${sample(motion.curves)}) and ${motion.durations.size} durations (${sample(motion.durations)}). Consider shared motion tokens.`);
  }

  const byRule = {};
  for (const { rule } of findings) byRule[rule] = (byRule[rule] ?? 0) + 1;
  return { target, filesScanned, summary: { totalFindings: findings.length, byRule }, findings };
}

function markdown({ target, filesScanned, summary, findings }) {
  const lines = ['# UX motion scan', '', `Target: ${target}`, `Files scanned: ${filesScanned}`, '',
    '| Rule | Findings |', '| --- | ---: |', `| Total | ${summary.totalFindings} |`];
  for (const [rule, count] of Object.entries(summary.byRule)) lines.push(`| ${rule} | ${count} |`);
  for (const [rule, count] of Object.entries(summary.byRule)) {
    lines.push('', `## ${rule}`);
    for (const { severity, file, line, detail } of findings.filter((item) => item.rule === rule).slice(0, 20)) {
      const location = line ? `${file}:${line}` : file;
      lines.push(`- **${severity}** \`${location}\` — ${detail}`);
    }
    if (count > 20) lines.push(`- ... and ${count - 20} more`);
  }
  return lines.join('\n');
}

function runCli(args) {
  let targetDir;
  let json = false;
  let maxFiles = 2000;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') json = true;
    else if (arg === '--max-files') {
      const value = args[++index];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error('--max-files requires a non-negative integer');
      }
      maxFiles = Number(value);
    } else if (!arg.startsWith('-') && targetDir === undefined) targetDir = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  const report = scanUxMotion(targetDir, { maxFiles });
  console.log(json ? JSON.stringify(report, null, 2) : markdown(report));
}

const entry = process.argv[1];
if (entry && fs.existsSync(entry) && fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
