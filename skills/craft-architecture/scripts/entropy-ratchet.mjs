import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cycleEdges } from './entropy-core.mjs';

const keyLengths = new Map([
  ['large-file', 1], ['cycle-edge', 2], ['parallel-suffix', 3], ['duplicate-basename', 2],
  ['deep-import', 2], ['unwired-gate', 4], ['soft-masked-gate', 4],
]);
const gateRules = new Set(['unwired-gate', 'soft-masked-gate']);
const channels = new Set(['local', 'ci', 'both']);
const id = ({ rule, key }) => JSON.stringify([rule, ...key]);
const compare = (a, b) => (a > b) - (a < b);

function compareEntries(a, b) {
  return compare(a.rule, b.rule) || a.key.reduce((order, part, index) => order || compare(part, b.key[index]), 0);
}

export function readBaseline(filename, { allowMissing = false } = {}) {
  const lstat = fs.lstatSync(filename, { throwIfNoEntry: false });
  const stat = fs.statSync(filename, { throwIfNoEntry: false });
  if (lstat?.isSymbolicLink() && !stat) throw new Error(`Baseline symlink target is missing: ${filename}`);
  if (allowMissing && !stat) return null;
  if (stat && !stat.isFile()) throw new Error(`Baseline is not a file: ${filename}`);
  const invalid = (reason) => new Error(`Invalid baseline ${filename}: ${reason}`);
  const source = fs.readFileSync(filename, 'utf8');
  let baseline;
  try {
    baseline = JSON.parse(source);
  } catch {
    throw invalid('expected valid JSON');
  }
  if (baseline?.formatVersion !== 1 || baseline.policyVersion !== 1
      || !Number.isSafeInteger(baseline.largeFileLines) || baseline.largeFileLines < 0
      || !Array.isArray(baseline.entries)) {
    throw invalid('expected version 1, a non-negative largeFileLines, and entries');
  }
  const seen = new Set();
  for (const [index, entry] of baseline.entries.entries()) {
    const { rule, key, value } = entry ?? {};
    if (!keyLengths.has(rule) || !Array.isArray(key) || key.length !== keyLengths.get(rule)
        || !key.every((part) => typeof part === 'string' && part.length > 0)
        || !Number.isSafeInteger(value) || value < 1
        || (rule === 'large-file' ? value <= baseline.largeFileLines : rule !== 'deep-import' && value !== 1)
        || (gateRules.has(rule) && !channels.has(key[3]))) {
      throw invalid(`invalid entry at index ${index}`);
    }
    const identity = id(entry);
    if (seen.has(identity)) throw invalid(`duplicate entry at index ${index}`);
    seen.add(identity);
  }
  return baseline;
}

// Apply size exemptions only here. The v1 ratchet still consumes every source
// hotspot and every cycle edge, independent of styles, changed paths or display caps.
export function evaluateThresholds(scan, changes) {
  const violations = [];
  const exemptedFiles = [];
  function checkSize(rule, files, limit) {
    for (const { file, lines } of files) {
      if (changes && !changes.files.has(file)) continue;
      const reason = scan.sizeExemptions.get(file);
      if (reason) {
        exemptedFiles.push({ file, reason });
        continue;
      }
      const previous = changes?.previousFile(file);
      const previousLines = previous?.rule === rule && !previous.exemption ? previous.lines : null;
      if (previousLines != null && lines <= previousLines) continue;
      const item = { rule, file, lines, limit };
      if (changes) item.previousLines = previousLines;
      violations.push(item);
    }
  }
  checkSize('large-file', scan.largeFiles, scan.largeFileLines);
  checkSize('large-style-file', scan.largeStyleFiles, scan.maxStyleLines);
  for (const [from, to] of cycleEdges(scan, changes)) violations.push({ rule: 'cycle-edge', from, to });
  return { status: violations.length ? 'failed' : 'pass', violations, exemptedCount: exemptedFiles.length, exemptedFiles };
}

export function createBaseline(scan, gates, largeFileLines) {
  const entries = [];
  const add = (rule, key, value = 1) => entries.push({ rule, key, value });
  for (const { file, lines } of scan.largeFiles) add('large-file', [file], lines);
  for (const edge of cycleEdges(scan)) add('cycle-edge', edge);
  for (const { dir, stem, files } of scan.parallelSuffixClusters) {
    for (const file of files) add('parallel-suffix', [dir, stem, file]);
  }
  for (const { basename, files } of scan.duplicateBasenames) {
    for (const dir of new Set(files.map(path.posix.dirname))) add('duplicate-basename', [basename, dir]);
  }
  const imports = new Map();
  for (const { file, specifier } of scan.deepRelativeImports) {
    const key = JSON.stringify([file, specifier]);
    imports.set(key, (imports.get(key) ?? 0) + 1);
  }
  for (const [key, count] of imports) add('deep-import', JSON.parse(key), count);
  for (const check of gates.checks) {
    for (const { code, channel, level } of check.findings) {
      if (level === 'debt') add(`${code}-gate`, [check.package, check.tool, check.config, channel]);
    }
  }
  return { formatVersion: 1, policyVersion: 1, largeFileLines, entries: entries.sort(compareEntries) };
}

function normalizeGateEntries(entries) {
  const normalized = [];
  const seen = new Set();
  for (const entry of entries) {
    const expanded = gateRules.has(entry.rule) && entry.key[3] === 'both'
      ? ['local', 'ci'].map((channel) => ({ ...entry, key: [...entry.key.slice(0, 3), channel] }))
      : [entry];
    for (const item of expanded) {
      const identity = id(item);
      if (!seen.has(identity)) {
        seen.add(identity);
        normalized.push(item);
      }
    }
  }
  return normalized.sort(compareEntries);
}

export function compareBaseline(baselinePath, baseline, current, gates) {
  const previous = new Map(normalizeGateEntries(baseline.entries).map((entry) => [id(entry), entry]));
  const exactChecks = new Map();
  const unknownScopes = new Set();
  for (const check of gates.checks) {
    const scope = [check.package, check.tool];
    const unknown = check.findings.filter(({ code }) => code === 'unknown')
      .flatMap(({ channel }) => channel === 'both' ? ['local', 'ci'] : [channel]);
    exactChecks.set(JSON.stringify([...scope, check.config]), new Set(unknown));
    for (const channel of unknown) unknownScopes.add(JSON.stringify([...scope, channel]));
  }
  const changes = { new: [], worsened: [], improved: [], resolved: [], indeterminate: [] };
  let unchanged = 0;
  for (const entry of normalizeGateEntries(current.entries)) {
    const identity = id(entry);
    const prior = previous.get(identity);
    previous.delete(identity);
    if (!prior) changes.new.push(entry);
    else if (entry.value === prior.value) unchanged += 1;
    else changes[entry.value > prior.value ? 'worsened' : 'improved']
      .push({ rule: entry.rule, key: entry.key, before: prior.value, after: entry.value });
  }
  for (const entry of [...previous.values()].sort(compareEntries)) {
    const [pkg, tool, config, channel] = entry.key;
    const exact = exactChecks.get(JSON.stringify([pkg, tool, config]));
    const unknown = gateRules.has(entry.rule) && (exact?.has(channel) ?? unknownScopes.has(JSON.stringify([pkg, tool, channel])));
    changes[unknown ? 'indeterminate' : 'resolved'].push(entry);
  }
  return {
    baselinePath, status: changes.new.length || changes.worsened.length ? 'regressed' : 'pass',
    summary: { new: changes.new.length, worsened: changes.worsened.length, unchanged,
      improved: changes.improved.length, resolved: changes.resolved.length, indeterminate: changes.indeterminate.length },
    ...changes,
  };
}

export function writeBaseline(filename, current, indeterminate) {
  const lstat = fs.lstatSync(filename, { throwIfNoEntry: false });
  const target = lstat?.isSymbolicLink() ? fs.realpathSync(filename) : filename;
  const entries = normalizeGateEntries([...current.entries, ...indeterminate]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.entropy-baseline-${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, 'wx');
  let replaced = false;
  try {
    let writeError = null;
    try {
      fs.writeFileSync(fd, `${JSON.stringify({ ...current, entries }, null, 2)}\n`);
    } catch (error) {
      writeError = error;
      throw error;
    } finally {
      try {
        fs.closeSync(fd);
      } catch (closeError) {
        if (!writeError) throw closeError;
      }
    }
    fs.renameSync(temp, target);
    replaced = true;
  } finally {
    if (!replaced) {
      try {
        fs.rmSync(temp, { force: true });
      } catch {}
    }
  }
}
