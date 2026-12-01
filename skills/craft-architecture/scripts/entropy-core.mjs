import fs from 'node:fs';
import path from 'node:path';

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

export function* walkFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory() && !skippedDirs.has(entry.name)) yield* walkFiles(filename);
    if (entry.isFile()) yield filename;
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

function findCycles(graph, components) {
  const cycles = [];
  for (const start of [...graph.keys()].sort()) {
    const { incoming, outgoing } = graph.get(start);
    const eligible = (file) => file >= start && components.get(file) === components.get(start);
    if (![...incoming].some(eligible) || ![...outgoing].some(eligible)) continue;

    // The smallest path owns the cycle. Follow only nodes that can close it.
    const reachable = new Set([start]);
    for (const file of reachable) {
      for (const previous of graph.get(file).incoming) {
        if (eligible(previous)) reachable.add(previous);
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

export function scanStructure(targetDir, largeFileLines) {
  const target = path.resolve(targetDir);
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${target}`);
  }

  const graph = new Map();
  const large = [];
  const clusters = new Map();
  const utilityFiles = new Map();
  const deepRelativeImports = [];
  let filesScanned = 0;
  for (const filename of walkFiles(target)) {
    if (!extensions.has(path.extname(filename).toLowerCase())) continue;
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
          deepRelativeImports.push({ file, line, specifier });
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
  const largeFiles = large.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
  const parallelSuffixClusters = [...clusters.values()]
    .filter(({ files, hasSuffix }) => hasSuffix && files.length >= 2)
    .map(({ dir, stem, files }) => ({ dir, stem, files }));
  const duplicateBasenames = [];
  for (const [basename, files] of utilityFiles) {
    const count = new Set(files.map((file) => path.posix.dirname(file))).size;
    if (count >= 3) duplicateBasenames.push({ basename, count, files });
  }
  const unreferencedCandidates = [...graph]
    .filter(([file, { incoming }]) => !incoming.size && isUnreferencedCandidate(file))
    .map(([file]) => file);
  return { target, filesScanned, graph, components: stronglyConnectedComponents(graph),
    largeFiles, parallelSuffixClusters, duplicateBasenames,
    deepRelativeImports, unreferencedCandidates };
}

export function summarizeStructure(scan, largeFileLines, top) {
  const { target, filesScanned, graph, components, largeFiles, parallelSuffixClusters, duplicateBasenames,
    deepRelativeImports, unreferencedCandidates } = scan;
  const cycles = findCycles(graph, components);
  const summary = {
    largeFiles: largeFiles.length, circularDependencies: cycles.length, parallelSuffixClusters: parallelSuffixClusters.length,
    duplicateBasenames: duplicateBasenames.length, deepRelativeImports: deepRelativeImports.length,
    unreferencedCandidates: unreferencedCandidates.length,
  };
  const truncated = {
    largeFiles: largeFiles.length > top,
    circularDependencies: cycles.length > limit,
    deepRelativeImports: deepRelativeImports.length > limit,
    unreferencedCandidates: unreferencedCandidates.length > limit,
  };
  return { target, filesScanned, thresholds: { largeFileLines, top }, summary, truncated,
    largeFiles: largeFiles.slice(0, top), circularDependencies: cycles.slice(0, limit), parallelSuffixClusters,
    duplicateBasenames, deepRelativeImports: deepRelativeImports.slice(0, limit),
    unreferencedCandidates: unreferencedCandidates.slice(0, limit) };
}

function stronglyConnectedComponents(graph) {
  // Iterative Tarjan keeps the traversal linear and avoids recursion on long import chains.
  const pending = [];
  const active = new Set();
  const index = new Map();
  const low = new Map();
  const component = new Map();
  for (const root of graph.keys()) {
    if (index.has(root)) continue;
    const stack = [];
    const enter = (file) => {
      index.set(file, index.size);
      low.set(file, index.get(file));
      active.add(file);
      pending.push(file);
      stack.push({ file, edges: graph.get(file).outgoing.values() });
    };
    enter(root);
    while (stack.length) {
      const { file, edges } = stack.at(-1);
      const next = edges.next();
      if (!next.done) {
        if (!index.has(next.value)) enter(next.value);
        else if (active.has(next.value)) low.set(file, Math.min(low.get(file), index.get(next.value)));
        continue;
      }
      stack.pop();
      if (low.get(file) === index.get(file)) {
        let member;
        do {
          member = pending.pop();
          active.delete(member);
          component.set(member, file);
        } while (member !== file);
      }
      if (stack.length) {
        const parent = stack.at(-1).file;
        low.set(parent, Math.min(low.get(parent), low.get(file)));
      }
    }
  }

  return component;
}

export function* cycleEdges({ graph, components }) {
  // A singleton component can only contribute a self-loop.
  for (const [file, { outgoing }] of graph) {
    for (const dependency of outgoing) {
      if (components.get(file) === components.get(dependency)) yield [file, dependency];
    }
  }
}
