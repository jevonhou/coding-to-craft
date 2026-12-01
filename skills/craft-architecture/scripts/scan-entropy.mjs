import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanStructure, summarizeStructure } from './entropy-core.mjs';
import { scanGates } from './scan-gates.mjs';
import { compareBaseline, createBaseline, readBaseline, writeBaseline } from './entropy-ratchet.mjs';

export function scanEntropy(targetDir = '.', { largeFileLines = 400, top = 15 } = {}) {
  return summarizeStructure(scanStructure(targetDir, largeFileLines), largeFileLines, top);
}

export function inspectEntropy(targetDir = '.', { largeFileLines, top = 15, gates = false, baselinePath = null } = {}) {
  const baseline = baselinePath === null ? null : readBaseline(baselinePath);
  return inspect(targetDir, { largeFileLines, top, gates }, baselinePath, baseline).report;
}

function inspect(targetDir = '.', { largeFileLines, top = 15, gates = false }, baselinePath, baseline) {
  if (baseline && largeFileLines !== undefined && largeFileLines !== baseline.largeFileLines) {
    throw new Error(`large-file-lines must match the baseline (${baseline.largeFileLines})`);
  }
  const threshold = largeFileLines ?? baseline?.largeFileLines ?? 400;
  const structure = scanStructure(targetDir, threshold);
  const report = summarizeStructure(structure, threshold, top);
  if (gates || baselinePath !== null) report.gates = scanGates(structure.target);
  const current = baselinePath === null ? null : createBaseline(structure, report.gates, threshold);
  if (baseline) report.ratchet = compareBaseline(path.resolve(baselinePath), baseline, current, report.gates);
  return { report, current };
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
  if (report.gates) {
    const { hasCiWorkflows, summary, checks } = report.gates;
    lines.push('', '## Gate verification', '', `CI workflows: ${hasCiWorkflows ? 'configured' : 'not configured'}`, '',
      `Checks: ${summary.totalChecks} | Unwired: ${summary.unwired} | Soft-masked: ${summary.softMasked} | Unknown: ${summary.unknown} | Advisory: ${summary.advisory}`);
    for (const { tool, config, local, ci, findings, evidence } of checks) {
      lines.push(`- **${tool}** (${config}) — local: ${local}, CI: ${ci}`);
      for (const { code, channel, level } of findings) lines.push(`  - ${code} (${channel}, ${level})`);
      for (const { file, line, reason } of evidence) lines.push(`  - \`${file}:${line}\` ${reason}`);
    }
  }
  if (report.ratchet) {
    const { baselinePath, status, summary, ...changes } = report.ratchet;
    lines.push('', `## Debt ratchet: ${status}`, '', `Baseline: ${baselinePath}`, '',
      Object.entries(summary).map(([label, count]) => `${label}: ${count}`).join(' | '));
    for (const [label, entries] of Object.entries(changes)) {
      for (const entry of entries) {
        const value = entry.value ?? `${entry.before} → ${entry.after}`;
        lines.push(`- ${label} — ${entry.rule} \`${JSON.stringify(entry.key)}\` (${value})`);
      }
    }
  }
  return lines.join('\n');
}

function runCli(args) {
  let targetDir;
  let json = false;
  let baselinePath = null;
  let writePath = null;
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') json = true;
    else if (arg === '--gates') options.gates = true;
    else if (arg === '--baseline' || arg === '--write-baseline') {
      const value = args[++index];
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a file path`);
      if (baselinePath !== null || writePath !== null) {
        throw new Error('Specify only one --baseline or --write-baseline');
      }
      if (arg === '--baseline') baselinePath = value;
      else writePath = value;
    } else if (arg === '--large-file-lines' || arg === '--top') {
      const value = args[++index];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`${arg} requires a non-negative integer`);
      }
      options[arg === '--top' ? 'top' : 'largeFileLines'] = Number(value);
    } else if (!arg.startsWith('-') && targetDir === undefined) targetDir = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  let report;
  if (writePath !== null) {
    const baseline = readBaseline(writePath, { allowMissing: true });
    const result = inspect(targetDir, options, writePath, baseline);
    report = result.report;
    if (report.ratchet?.status !== 'regressed') writeBaseline(writePath, result.current, report.ratchet?.indeterminate ?? []);
  } else {
    report = inspectEntropy(targetDir, { ...options, baselinePath });
  }
  console.log(json ? JSON.stringify(report, null, 2) : markdown(report));
  if (report.ratchet?.status === 'regressed') process.exitCode = 2;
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
