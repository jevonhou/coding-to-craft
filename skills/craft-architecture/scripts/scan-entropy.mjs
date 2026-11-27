import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const jsExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const graphExtensions = [...jsExtensions, '.vue', '.svelte'];
const extensionSubstitutions = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};
const extensions = new Set([...graphExtensions, '.py', '.go', '.rs', '.swift']);
const skippedDirs = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.nuxt',
  '.svelte-kit', '.turbo', 'vendor', '.cache', 'target', '__pycache__', '.venv', 'venv', 'Pods',
]);
const utilities = new Set(['utils', 'helpers', 'common', 'constants', 'types', 'shared', 'format', 'config', 'client', 'api']);
const suffixes = /(?:[-_]v[23]|V[23]|[-_](?:old|new|legacy|backup|copy|compat)|Old|New|Legacy|Backup|Copy)+$/;
const limit = 30;

function* sourceFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory() && !skippedDirs.has(entry.name)) yield* sourceFiles(filename);
    if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) yield filename;
  }
}

function* relativeImports(source, component) {
  const mask = (value) => value.replace(/[^\r\n]/g, ' ');
  const code = component
    ? source.replace(/<!--[\s\S]*?(?:-->|$)|(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)|[^<]+|</gi,
      (match, open, body, close) => open ? mask(open) + body + mask(close) : mask(match))
    : source;

  const quoted = /"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/.source;
  const templates = /`(?:\\[\s\S]|[^`\\])*`/.source;
  const strings = `${quoted}|${templates}`;
  const comments = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*/.source;
  const stripped = code.replace(new RegExp(`${comments}|${strings}`, 'g'),
    (token) => token.startsWith('/') ? mask(token) : token);
  const bindings = String.raw`(?:\{[^{}]*\}|\*\s+as\s+[\w$]+)`;
  const importClause = String.raw`import\b\s*(?:(?:type\s+)?(?:[\w$]+\s*,\s*${bindings}|${bindings}|[\w$]+)\s*\bfrom\s*)?`;
  const exportClause = String.raw`export\s*(?:type\s+)?(?:\{[^{}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*`;
  const statement = String.raw`(?:${importClause}|${exportClause})(?<statement>${quoted})`;
  const call = String.raw`(?:import|require)\s*\(\s*(?<call>${quoted})(?=\s*[,\)])`;
  const imports = new RegExp(String.raw`(?<![\w$.])(?:${statement}|${call})|${strings}`, 'g');

  let line = 1;
  const breaks = source.matchAll(/\n/g);
  let nextBreak = breaks.next().value;
  for (const match of stripped.matchAll(imports)) {
    const literal = match.groups.statement ?? match.groups.call;
    if (!literal) continue;
    const specifier = literal.slice(1, -1);
    if (!/^\.{1,2}(?:\/|$)/.test(specifier)) continue;
    while (nextBreak && nextBreak.index < match.index) {
      line += 1;
      nextBreak = breaks.next().value;
    }
    yield { line, specifier };
  }
}

function resolveImport(graph, file, specifier) {
  const base = path.posix.join(path.posix.dirname(file), specifier);
  const extension = path.posix.extname(base);
  const type = extension.toLowerCase();
  if (graphExtensions.includes(type)) {
    if (base.endsWith('/')) return undefined;
    const stem = base.slice(0, -extension.length);
    for (const suffix of extensionSubstitutions[type] ?? []) {
      const candidate = stem + suffix;
      if (graph.has(candidate)) return candidate;
    }
    return graph.has(base) ? base : undefined;
  }
  for (const stem of [base.replace(/\/$/, ''), path.posix.join(base, 'index')]) {
    for (const extension of graphExtensions) {
      const candidate = stem + extension;
      if (graph.has(candidate)) return candidate;
    }
  }
  return undefined;
}

function findCycles(graph) {
  const cycles = [];
  for (const start of [...graph.keys()].sort()) {
    const { incoming, outgoing } = graph.get(start);
    if (![...incoming].some((file) => file >= start) || ![...outgoing].some((file) => file >= start)) continue;

    // The smallest path owns the cycle. Follow only nodes that can close it.
    const reachable = new Set([start]);
    for (const file of reachable) {
      for (const previous of graph.get(file).incoming) {
        if (previous >= start) reachable.add(previous);
      }
    }
    const active = new Set([start]);
    const stack = [{ file: start, edges: outgoing.values() }];
    while (stack.length && cycles.length <= limit) {
      const { file, edges } = stack.at(-1);
      const next = edges.next();
      if (next.done) {
        stack.pop();
        active.delete(file);
      } else if (next.value === start) {
        cycles.push([...active, start]);
      } else if (reachable.has(next.value) && !active.has(next.value)) {
        active.add(next.value);
        stack.push({ file: next.value, edges: graph.get(next.value).outgoing.values() });
      }
    }
    if (cycles.length > limit) break;
  }
  return cycles;
}

function isTest(file) {
  const stem = path.posix.basename(file, path.posix.extname(file));
  return /(?:^|\/)(?:tests?|__tests__|specs?)\//.test(file)
    || /(?:^|[._-])(?:test|spec)(?:[._-]|$)/.test(stem);
}

function isUnreferencedCandidate(file) {
  return jsExtensions.includes(path.posix.extname(file).toLowerCase()) && !isTest(file)
    && !/^(?:index|main|app|server|cli|page|layout|route|loading|error|middleware)\./.test(path.posix.basename(file))
    && !/\.(?:stories|config|d)\.[^.]+$/.test(file)
    && !/(?:^|\/)(?:bin|scripts|pages|app)\//.test(file);
}

export function scanEntropy(targetDir = '.', { largeFileLines = 400, top = 15 } = {}) {
  const target = path.resolve(targetDir);
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${target}`);
  }

  const graph = new Map();
  const large = [];
  const clusters = new Map();
  const utilityFiles = new Map();
  const deepRelativeImports = [];
  let deepRelativeImportCount = 0;
  let filesScanned = 0;
  for (const filename of sourceFiles(target)) {
    const file = path.relative(target, filename).split(path.sep).join('/');
    const source = fs.readFileSync(filename, 'utf8');
    const lines = source ? source.split('\n').length - Number(source.endsWith('\n')) : 0;
    if (lines > largeFileLines) large.push({ file, lines });
    filesScanned += 1;

    const extension = path.posix.extname(file);
    const type = extension.toLowerCase();
    if (graphExtensions.includes(type)) {
      const imports = [];
      for (const { line, specifier } of relativeImports(source, type === '.vue' || type === '.svelte')) {
        imports.push(specifier);
        if (/^(?:\.\.\/){3}/.test(specifier)) {
          deepRelativeImportCount += 1;
          if (deepRelativeImports.length < limit) deepRelativeImports.push({ file, line, specifier });
        }
      }
      graph.set(file, { imports, outgoing: new Set(), incoming: new Set() });
    }
    if (isTest(file)) continue;

    const dir = path.posix.dirname(file);
    const basename = path.posix.basename(file, extension);
    const stem = basename.replace(suffixes, '');
    if (stem.length > 0) {
      const key = `${dir}\0${stem}`;
      if (!clusters.has(key)) clusters.set(key, { dir, stem, files: [], hasSuffix: false });
      const cluster = clusters.get(key);
      cluster.files.push(file);
      if (stem !== basename) cluster.hasSuffix = true;
    }
    if (utilities.has(basename)) {
      if (!utilityFiles.has(basename)) utilityFiles.set(basename, []);
      utilityFiles.get(basename).push(file);
    }
  }

  for (const [file, node] of graph) {
    for (const specifier of node.imports) {
      const dependency = resolveImport(graph, file, specifier);
      if (!dependency) continue;
      node.outgoing.add(dependency);
      graph.get(dependency).incoming.add(file);
    }
  }
  const largeFiles = large.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file)).slice(0, top);
  const parallelSuffixClusters = [...clusters.values()]
    .filter(({ files, hasSuffix }) => hasSuffix && files.length >= 2)
    .map(({ dir, stem, files }) => ({ dir, stem, files }));
  const duplicateBasenames = [];
  for (const [basename, files] of utilityFiles) {
    const count = new Set(files.map((file) => path.posix.dirname(file))).size;
    if (count >= 3) duplicateBasenames.push({ basename, count, files });
  }
  const unreferencedCandidates = [];
  let unreferencedCandidateCount = 0;
  for (const [file, { incoming }] of graph) {
    if (incoming.size || !isUnreferencedCandidate(file)) continue;
    unreferencedCandidateCount += 1;
    if (unreferencedCandidates.length < limit) unreferencedCandidates.push(file);
  }
  const cycles = findCycles(graph);
  const summary = {
    largeFiles: large.length, circularDependencies: cycles.length, parallelSuffixClusters: parallelSuffixClusters.length,
    duplicateBasenames: duplicateBasenames.length, deepRelativeImports: deepRelativeImportCount,
    unreferencedCandidates: unreferencedCandidateCount,
  };
  const truncated = {
    largeFiles: large.length > top,
    circularDependencies: cycles.length > limit,
    deepRelativeImports: deepRelativeImportCount > limit,
    unreferencedCandidates: unreferencedCandidateCount > limit,
  };
  return { target, filesScanned, thresholds: { largeFileLines, top }, summary, truncated,
    largeFiles, circularDependencies: cycles.slice(0, limit), parallelSuffixClusters, duplicateBasenames,
    deepRelativeImports, unreferencedCandidates };
}

function markdown(report) {
  const lines = ['# Architecture entropy scan', '', `Target: ${report.target}`, `Files scanned: ${report.filesScanned}`, '',
    '| Metric | Count |', '| --- | ---: |'];
  const sections = [
    ['Large files', 'largeFiles', ({ file, lines }) => `\`${file}\` (${lines} lines)`],
    ['Circular dependencies', 'circularDependencies', (cycle) => cycle.map((file) => `\`${file}\``).join(' → ')],
    ['Parallel suffix clusters', 'parallelSuffixClusters', ({ dir, stem, files }) => `\`${dir}/${stem}\` (${files.join(', ')})`],
    ['Duplicate basenames', 'duplicateBasenames', ({ basename, count, files }) => `\`${basename}\` in ${count} directories (${files.join(', ')})`],
    ['Deep relative imports', 'deepRelativeImports', ({ file, line, specifier }) => `\`${file}:${line}\` imports \`${specifier}\``],
    ['Unreferenced candidates (verify against dynamic imports)', 'unreferencedCandidates', (file) => `\`${file}\``],
  ];
  for (const [label, metric] of sections) {
    const total = report.summary[metric];
    let count = String(total);
    if (report.truncated[metric]) {
      const shown = report[metric].length;
      count = metric === 'circularDependencies' ? `≥${total} (capped at ${shown}+)` : `${total} (showing ${shown} of ${total})`;
    }
    lines.push(`| ${label} | ${count} |`);
  }
  for (const [label, metric, format] of sections) {
    if (report[metric].length) lines.push('', `## ${label}`, ...report[metric].map((item) => `- ${format(item)}`));
  }
  return lines.join('\n');
}

function runCli(args) {
  let targetDir;
  let json = false;
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') json = true;
    else if (arg === '--large-file-lines' || arg === '--top') {
      const value = args[++index];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`${arg} requires a non-negative integer`);
      }
      options[arg === '--top' ? 'top' : 'largeFileLines'] = Number(value);
    } else if (!arg.startsWith('-') && targetDir === undefined) targetDir = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  const report = scanEntropy(targetDir, options);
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
