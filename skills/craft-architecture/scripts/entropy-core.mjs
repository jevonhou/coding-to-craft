import fs from 'node:fs';
import path from 'node:path';
import { compressionSignal, countLines, hasGeneratedHeader, largeFileExemptionReason, relativeImports, scriptSource } from './source-signals.mjs';

const jsExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const graphExtensions = [...jsExtensions, '.vue', '.svelte'];
const extensionSubstitutions = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};
const extensions = new Set([...graphExtensions, '.py', '.go', '.rs', '.swift']);
const styleExtensions = new Set(['.css', '.scss', '.less']);
const skippedDirs = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.nuxt',
  '.svelte-kit', '.turbo', 'vendor', '.cache', 'target', '__pycache__', '.venv', 'venv', 'Pods',
]);
const utilities = new Set(['utils', 'helpers', 'common', 'constants', 'types', 'shared', 'format', 'config', 'client', 'api']);
const suffixes = /(?:[-_]v[23]|V[23]|[-_](?:old|new|legacy|backup|copy|compat)|Old|New|Legacy|Backup|Copy)+$/;
const limit = 30;

export function* walkEntries(dir, { includeSymlinks = false } = {}) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const filename = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      if (includeSymlinks) yield { filename, isSymlink: true };
    } else if (entry.isDirectory()) {
      if (!skippedDirs.has(entry.name)) yield* walkEntries(filename, { includeSymlinks });
    } else if (entry.isFile()) {
      yield { filename, isSymlink: false };
    }
  }
}

export function* walkFiles(dir) {
  for (const { filename } of walkEntries(dir)) yield filename;
}

function resolveImport(file, specifier, exists) {
  const base = path.posix.join(path.posix.dirname(file), specifier);
  const extension = path.posix.extname(base);
  const type = extension.toLowerCase();
  if (graphExtensions.includes(type)) {
    if (base.endsWith('/')) return undefined;
    const stem = base.slice(0, -extension.length);
    for (const suffix of extensionSubstitutions[type] ?? []) {
      const candidate = stem + suffix;
      if (exists(candidate)) return candidate;
    }
    return exists(base) ? base : undefined;
  }
  for (const stem of [base.replace(/\/$/, ''), path.posix.join(base, 'index')]) {
    for (const extension of graphExtensions) {
      const candidate = stem + extension;
      if (exists(candidate)) return candidate;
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

export function sizeRule(file) {
  const type = path.posix.extname(file).toLowerCase();
  if (file.split('/').slice(0, -1).some((dir) => skippedDirs.has(dir))) return null;
  if (styleExtensions.has(type)) return 'large-style-file';
  return extensions.has(type) ? 'large-file' : null;
}

export function sizeExemption(file, source) {
  if (isTest(file)) return 'test';
  if (/\.generated\./i.test(path.posix.basename(file)) || hasGeneratedHeader(source)) return 'generated';
  if (/\.d\.ts$/i.test(file)) return 'declaration';
  const cohesiveReason = largeFileExemptionReason(source, path.posix.extname(file).toLowerCase());
  return cohesiveReason ? `cohesive: ${cohesiveReason}` : null;
}

function isUnreferencedCandidate(file) {
  return jsExtensions.includes(path.posix.extname(file).toLowerCase()) && !isTest(file)
    && !/^(?:index|main|app|server|cli|page|layout|route|loading|error|middleware)\./.test(path.posix.basename(file))
    && !/\.(?:stories|config|d)\.[^.]+$/.test(file)
    && !/(?:^|\/)(?:bin|scripts|pages|app)\//.test(file);
}

export function scanStructure(targetDir, largeFileLines = 400, maxStyleLines = 500) {
  const target = path.resolve(targetDir);
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${target}`);
  }

  const graph = new Map();
  const largeFiles = [];
  const largeStyleFiles = [];
  const sizeExemptions = new Map();
  const directories = new Map();
  const compressedLines = [];
  const clusters = new Map();
  const utilityFiles = new Map();
  const deepRelativeImports = [];
  let filesScanned = 0;
  let styleFilesScanned = 0;
  for (const filename of walkFiles(target)) {
    const file = path.relative(target, filename).split(path.sep).join('/');
    const rule = sizeRule(file);
    if (!rule) continue;
    const style = rule === 'large-style-file';
    const dir = path.posix.dirname(file);
    const name = path.posix.basename(file);
    const source = fs.readFileSync(filename, 'utf8');
    const lines = countLines(source);
    const exemption = sizeExemption(file, source);
    const handwritten = exemption !== 'test' && exemption !== 'generated';
    if (lines > (style ? maxStyleLines : largeFileLines)) {
      (style ? largeStyleFiles : largeFiles).push({ file, lines });
      if (exemption) sizeExemptions.set(file, exemption);
    }
    if (handwritten) {
      if (!directories.has(dir)) directories.set(dir, { dir, files: 0, lines: 0 });
      const total = directories.get(dir);
      total.files += 1;
      total.lines += lines;
    }
    if (style) {
      styleFilesScanned += 1;
      continue;
    }

    filesScanned += 1;
    const extension = path.posix.extname(file);
    const type = extension.toLowerCase();
    const code = scriptSource(source, type);
    if (handwritten && !/\.min\./i.test(name) && lines >= Math.floor(largeFileLines * 0.7)) {
      const signal = compressionSignal(code, type);
      if (signal) compressedLines.push({ file, lines, level: 'advisory', ...signal });
    }
    if (graphExtensions.includes(type)) {
      const imports = [];
      for (const { line, specifier } of relativeImports(code)) {
        imports.push(specifier);
        if (/^(?:\.\.\/){3}/.test(specifier)) {
          deepRelativeImports.push({ file, line, specifier });
        }
      }
      graph.set(file, { imports, outgoing: new Set(), incoming: new Set() });
    }
    if (exemption === 'test') continue;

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

  const exists = (file) => graph.has(file);
  for (const [file, node] of graph) {
    for (const specifier of node.imports) {
      const dependency = resolveImport(file, specifier, exists);
      if (!dependency) continue;
      node.outgoing.add(dependency);
      graph.get(dependency).incoming.add(file);
    }
  }
  const bySize = (a, b) => b.lines - a.lines || a.file.localeCompare(b.file);
  largeFiles.sort(bySize);
  largeStyleFiles.sort(bySize);
  const directoryTotals = [...directories.values()].sort((a, b) => b.lines - a.lines || a.dir.localeCompare(b.dir));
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
    largeFileLines, maxStyleLines, styleFilesScanned, largeStyleFiles, sizeExemptions, directoryTotals, compressedLines,
    largeFiles, parallelSuffixClusters, duplicateBasenames,
    deepRelativeImports, unreferencedCandidates };
}

export function summarizeStructure(scan, largeFileLines = scan.largeFileLines, top = 15) {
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
  return { target, filesScanned, thresholds: { largeFileLines, maxStyleLines: scan.maxStyleLines, top }, summary, truncated,
    styleFilesScanned: scan.styleFilesScanned, largeStyleFileCount: scan.largeStyleFiles.length,
    largeStyleFiles: scan.largeStyleFiles.slice(0, top), directoryTotals: scan.directoryTotals.slice(0, top),
    compressedLines: scan.compressedLines,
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

export function* cycleEdges({ graph, components }, changes) {
  const removed = changes?.deletedOrMovedOldPaths;
  const existed = (file) => removed.has(file) || (graph.has(file) && !changes.isAddedPath(file));
  for (const [file, { outgoing, imports }] of graph) {
    let priorTargets;
    for (const dependency of outgoing) {
      if (components.get(file) !== components.get(dependency)) continue;
      if (changes && !changes.files.has(file) && !changes.files.has(dependency)) {
        if (!removed?.size) continue;
        // Replay the unchanged imports against the old paths, excluding new names.
        // A different specifier may already have linked the same endpoints.
        priorTargets ??= new Set(imports.map((specifier) => resolveImport(file, specifier, existed)));
        if (priorTargets.has(dependency)) continue;
      }
      yield [file, dependency];
    }
  }
}
