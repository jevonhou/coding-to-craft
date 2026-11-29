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
  return source.replace(tokens, (token) => /^[/<]/.test(token) ? mask(token) : token);
}

const quoted = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/.source;
const quotedStrings = new RegExp(quoted, 'g');
const expressionContent = `(?:${quoted}|[^{}"'\x60])`;
const expression = String.raw`\{(?:${expressionContent}|\{${expressionContent}*\})*\}`;
const tagContent = String.raw`(?:${quoted}|${expression}|[^<>"'{}\x60])*`;
const attributeValue = String.raw`(?:${quoted}|${expression}|[^\s"'=<>{}\x60]+)`;
const attributes = new RegExp(String.raw`(?:^|\s)([\w:-]+)(?:\s*=\s*(${attributeValue}))?|${expression}`, 'g');
const motionProperty = '(?:transition(?:-property|-duration|-timing-function)?|animation(?:-duration|-timing-function)?)';
const inlineProperty = new RegExp(`^${motionProperty}$`);
const time = String.raw`\d*\.?\d+(?:ms|s)`;
const timeToken = new RegExp(`^${time}$`);
const durations = new RegExp(String.raw`(?<![\w.-])${time}(?![\w.-])`, 'gi');
const easing = /^(?:ease|ease-in|ease-out|ease-in-out|linear(?:\(\))?|step-start|step-end|steps\(\)|cubic-bezier\(\)|normal|allow-discrete)$/;

function mask(value) {
  return value.replace(/[^\r\n]/g, ' ');
}

function transitionLayers(value) {
  let depth = 0;
  const outer = value.toLowerCase().replace(/[()]|[^()]+/g, (token) => {
    if (token === '(') return depth++ === 0 ? '(' : '';
    if (token === ')') return --depth === 0 ? ')' : '';
    return depth ? '' : token;
  });
  return outer.split(',').map((layer) => layer.trim().split(/\s+/));
}

function scanDeclaration(property, value, index, motion, add) {
  value = value.replace(/\s*!\s*important\s*$/i, '').trim();
  if (!value || /^none$/i.test(value)) return;

  motion.present = true;
  for (const [literal] of value.matchAll(durations)) {
    const lower = literal.toLowerCase();
    // Parse seconds with a decimal exponent to avoid rounding during multiplication.
    motion.durations.add(Number(lower.endsWith('ms') ? lower.slice(0, -2) : `${lower.slice(0, -1)}e3`));
  }
  for (const [curve] of value.matchAll(/\bcubic-bezier\(\s*[+-]?(?:\d*\.)?\d+(?:\s*,\s*[+-]?(?:\d*\.)?\d+){3}\s*\)/gi)) {
    const points = curve.slice(curve.indexOf('(') + 1, -1).split(',').map(Number);
    motion.curves.add(`cubic-bezier(${points.join(', ')})`);
  }
  if (property !== 'transition' && property !== 'transition-property') return;

  const layers = transitionLayers(value);
  if (layers.some((layer) => layer.includes('all') || (property === 'transition'
    && layer.some((token) => timeToken.test(token))
    && layer.every((token) => timeToken.test(token) || easing.test(token))))) {
    add(index, 'transition-all', 'high', 'Name the properties that need to transition.');
  }
  const layout = [...new Set(layers.flat().filter((token) => layoutProperties.has(token)))];
  if (layout.length) {
    add(index, 'layout-thrashing-transition', 'high', `Transitioning ${layout.join(', ')} can trigger layout each frame.`);
  }
}

function scanCss(source, offset, indented, motion, add) {
  const css = source.replace(quotedStrings, mask);
  if (/@keyframes\b/i.test(css)) motion.present = true;
  if (/@media\b[^{};]*(?<![\w-])prefers-reduced-motion(?![\w-])/i.test(css)) motion.reduced = true;
  if (/(?<![\w-])--(?:ease|motion|duration)-[\w-]+\s*:/.test(css)) motion.centralized = true;

  const prefix = indented ? String.raw`(?:^|[;{\n])` : '(?:^|[;{])';
  const value = indented ? /(?:[^;{}\r\n,]|,(?:[ \t]*\r?\n)?)+/.source : '[^;{}]+';
  const declarations = new RegExp(String.raw`${prefix}\s*(${motionProperty})\s*:[ \t]*(${value})`, 'gi');
  for (const match of css.matchAll(declarations)) {
    const [, property, value] = match;
    scanDeclaration(property.toLowerCase(), value, offset + match.index + match[0].indexOf(property), motion, add);
  }
}

function scanScript(source, motion, importedIcons) {
  const code = source.replace(quotedStrings, mask);
  if (/(?<!\bfunction\s+\*?\s*)\buseReducedMotion\s*\(/.test(code)) motion.reduced = true;
  if (/\b(?:motionTokens|EASINGS)\b/.test(code)) motion.centralized = true;

  const imports = new RegExp(String.raw`\bimport\s+([\w$,\s*{}]+?)\s+from\s*(["'])([^"']+)\2|${quoted}`, 'g');
  const iconPackage = /^(?:lucide-react$|@heroicons\/|react-icons(?:\/|$)|@tabler\/icons(?:[-/]|$)|phosphor-react$|@radix-ui\/react-icons$)/;
  for (const [, bindings, , name] of source.matchAll(imports)) {
    if (!name || !iconPackage.test(name)) continue;
    const defaultImport = /^([\w$]+)(?=\s*(?:,|$))/.exec(bindings);
    if (defaultImport) importedIcons.add(defaultImport[1]);
    const namespace = /\*\s+as\s+([\w$]+)/.exec(bindings);
    if (namespace) importedIcons.add(`${namespace[1]}.`);
    const named = /\{([^}]*)\}/.exec(bindings);
    for (const binding of named?.[1].split(',') ?? []) {
      const local = binding.trim().split(/\s+as\s+/).at(-1);
      if (local) importedIcons.add(local);
    }
  }
}

function scanClasses(value, offset, motion, add) {
  for (const token of value.matchAll(/\S+/g)) {
    const name = token[0];
    if (/(?:^|:)motion-reduce:/.test(name)) motion.reduced = true;
    if (/(?:^|:)!?(?:transition(?:!?$|-[\w\[])|animate-[\w\[])/.test(name)
      && !/(?:^|:)!?(?:transition|animate)-none!?$/.test(name)) motion.present = true;
    if (/(?:^|:)!?transition-all!?$/.test(name)) {
      add(offset + token.index, 'transition-all', 'high', 'Use a utility that targets specific properties.');
    }
  }
}

function hasLabel(value) {
  if (value.startsWith('{')) {
    value = value.slice(1, -1).trim();
    if (/^(?:undefined|null|false|void\s+0)$/.test(value)) return false;
  }
  if (/^["'`]/.test(value)) value = value.slice(1, -1);
  return value.trim().length > 0;
}

function isIconOnly(body, importedIcons) {
  const content = body.replace(/\{\s*\}/g, '').trim();
  const icons = new RegExp(String.raw`(?:<svg(?=[\s/>])${tagContent}(?:\/>|>[\s\S]*?<\/svg\s*>)|<i(?=[\s>])${tagContent}>\s*<\/i\s*>|<([A-Z][\w$.]*)(?=[\s/>])${tagContent}\/>)\s*`, 'y');
  while (icons.lastIndex < content.length) {
    const match = icons.exec(content);
    if (!match) return false;
    const component = match[1];
    if (component && !component.endsWith('Icon') && !importedIcons.has(component)
      && !importedIcons.has(`${component.split('.')[0]}.`)) return false;
  }
  return content.length > 0;
}

function scanMarkup(code, jsx, motion, add) {
  const tag = String.raw`<(?<closing>\/)?(?<name>[A-Za-z][\w.:-]*)(?=[\s/>])(?<attrs>${tagContent})>`;
  const block = String.raw`<(?<block>style|script)(?=[\s>])(?<blockAttrs>${tagContent})>(?<body>[\s\S]*?)<\/\k<block>\s*>`;
  const markup = new RegExp(jsx ? `${tag}|${quoted}` : `${block}|${tag}`, jsx ? 'g' : 'gi');
  const styleEntries = new RegExp(String.raw`[,{}]\s*(?:["'])?([a-zA-Z-]+)(?:["'])?\s*:\s*(${quoted})(?=\s*[,}])`, 'g');
  const importedIcons = new Set();
  const unlabeledButtons = [];
  let button;
  if (jsx) scanScript(code, motion, importedIcons);

  for (const match of code.matchAll(markup)) {
    const { block, blockAttrs, body, closing, name, attrs } = match.groups;
    if (block) {
      if (block.toLowerCase() === 'style') scanCss(body, match.index + block.length + blockAttrs.length + 2, false, motion, add);
      else scanScript(body, motion, importedIcons);
      continue;
    }
    if (!name) continue;
    const isButton = name.toLowerCase() === 'button';
    if (closing) {
      if (isButton && button) {
        if (!button.labeled) unlabeledButtons.push({ index: button.index, body: code.slice(button.end, match.index) });
        button = undefined;
      }
      continue;
    }

    let labeled = false;
    for (const attribute of attrs.matchAll(attributes)) {
      const [, name, value] = attribute;
      if (!value) continue;
      const key = name.toLowerCase();
      const offset = match.index + match[0].length - attrs.length - 1 + attribute.index + attribute[0].length - value.length;
      const quotedValue = /^["']/.test(value);
      if (key === 'class' || key === 'classname' || key === ':class') {
        if (key === ':class' || value.startsWith('{')) {
          for (const literal of value.slice(1, -1).matchAll(quotedStrings)) {
            scanClasses(literal[0].slice(1, -1), offset + literal.index + 2, motion, add);
          }
        } else {
          scanClasses(quotedValue ? value.slice(1, -1) : value, offset + Number(quotedValue), motion, add);
        }
      } else if (key === 'style') {
        if (quotedValue) scanCss(value.slice(1, -1), offset + 1, false, motion, add);
        else if (/^\{\s*\{/.test(value)) {
          for (const entry of value.matchAll(styleEntries)) {
            const property = entry[1].replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
            if (inlineProperty.test(property)) {
              scanDeclaration(property, entry[2].slice(1, -1), offset + entry.index + entry[0].indexOf(entry[1]), motion, add);
            }
          }
        }
      } else if (isButton && /^(?:aria-label|aria-labelledby|title)$/.test(key) && hasLabel(value)) {
        labeled = true;
      }
    }
    if (isButton) button = /\/$/.test(attrs) ? undefined : { index: match.index, end: match.index + match[0].length, labeled };
  }

  for (const { index, body } of unlabeledButtons) {
    if (isIconOnly(body, importedIcons)) add(index, 'icon-button-missing-label', 'medium', 'Give the icon-only button an accessible label.');
  }
}

function scanFile(source, file, motion) {
  const extension = path.posix.extname(file).toLowerCase();
  const code = stripComments(source);
  const matches = [];
  const add = (index, rule, severity, detail) => matches.push({ index, rule, severity, detail });

  if (/\.(?:css|scss|sass|less)$/.test(extension)) scanCss(code, 0, extension === '.sass', motion, add);
  else scanMarkup(code, extension === '.tsx' || extension === '.jsx', motion, add);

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
  let truncated = false;
  for (const filename of sourceFiles(target)) {
    if (filesScanned >= maxFiles) {
      truncated = true;
      break;
    }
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
    const sample = (values, unit = '') => [...values].slice(0, 6).map((value) => `${value}${unit}`).join(', ') || 'none';
    repositoryFinding('ad-hoc-motion-tokens', 'low',
      `${motion.curves.size} easing curves (${sample(motion.curves)}) and ${motion.durations.size} durations (${sample(motion.durations, 'ms')}). Consider shared motion tokens.`);
  }

  const byRule = {};
  for (const { rule } of findings) byRule[rule] = (byRule[rule] ?? 0) + 1;
  return { target, filesScanned, truncated, summary: { totalFindings: findings.length, byRule }, findings };
}

function markdown({ target, filesScanned, truncated, summary, findings }) {
  const lines = ['# UX motion scan', '', `Target: ${target}`, `Files scanned: ${filesScanned}`];
  if (truncated) lines.push('**Warning:** Scan truncated at the file limit. More scannable files remain.');
  lines.push('', '| Rule | Findings |', '| --- | ---: |', `| Total | ${summary.totalFindings} |`);
  for (const [rule, count] of Object.entries(summary.byRule)) lines.push(`| ${rule} | ${count} |`);
  for (const [rule, count] of Object.entries(summary.byRule)) {
    lines.push('', `## ${rule}`);
    for (const { severity, file, line, detail } of findings.filter((item) => item.rule === rule).slice(0, 20)) {
      const location = line ? `${file}:${line}` : file;
      lines.push(`- **${severity}** \`${location}\` — ${detail}`);
    }
    if (count > 20) lines.push(`- ... and ${count - 20} more`);
  }
  lines.push('', '> Note: Static findings (including 0 findings) are baseline leads, not a visual sign-off — verify all changed flows and reduced-motion behavior in a live UI (a single reduced-motion rule elsewhere does not guarantee every animated component honors it).');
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
