import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanStructure, summarizeStructure } from './entropy-core.mjs';
import { changedSince } from './git-changed.mjs';
import { scanGates } from './scan-gates.mjs';
import { scanProse } from './scan-prose.mjs';
import { compareBaseline, createBaseline, evaluateThresholds, readBaseline, writeBaseline } from './entropy-ratchet.mjs';

export function scanEntropy(targetDir = '.', options = {}) {
  return inspect(targetDir, options, null, null).report;
}

export function inspectEntropy(targetDir = '.', { baselinePath = null, ...options } = {}) {
  const baseline = baselinePath === null ? null : readBaseline(baselinePath);
  return inspect(targetDir, options, baselinePath, baseline).report;
}

function inspect(targetDir = '.', options, baselinePath, baseline) {
  const { largeFileLines, maxStyleLines, top, gates, prose, proseBudgetBytes, failOnThreshold, changedSince: ref } = options;
  if (baseline && largeFileLines !== undefined && largeFileLines !== baseline.largeFileLines) {
    throw new Error(`large-file-lines must match the baseline (${baseline.largeFileLines})`);
  }
  const changes = ref == null ? null : changedSince(targetDir, ref);
  const structure = scanStructure(targetDir, largeFileLines ?? baseline?.largeFileLines, maxStyleLines);
  const report = summarizeStructure(structure, structure.largeFileLines, top);
  if (changes) report.changedSince = { ref, commit: changes.commit, files: [...changes.files].sort() };
  if (changes || failOnThreshold) report.thresholdGate = evaluateThresholds(structure, changes);
  if (gates || baselinePath !== null) report.gates = scanGates(structure.target);
  if (prose || proseBudgetBytes !== undefined) report.prose = scanProse(structure.target, { budgetBytes: proseBudgetBytes });
  const current = baselinePath === null ? null : createBaseline(structure, report.gates, structure.largeFileLines);
  if (baseline) report.ratchet = compareBaseline(path.resolve(baselinePath), baseline, current, report.gates);
  return { report, current };
}

function markdown(report, failOnThreshold) {
  const lines = ['# Architecture entropy scan', '', `Target: ${report.target}`, `Files scanned: ${report.filesScanned}`,
    `Style files scanned: ${report.styleFilesScanned}`,
    `Line limits: source ${report.thresholds.largeFileLines}, style ${report.thresholds.maxStyleLines}`, '',
    '| Metric | Count |', '| --- | ---: |'];
  const size = ({ file, lines }) => `\`${file}\` (${lines} lines)`;
  const sections = [
    ['Large files', 'largeFiles', size],
    ['Large style files', 'largeStyleFiles', size],
    ['Circular dependencies', 'circularDependencies', (cycle) => cycle.map((file) => `\`${file}\``).join(' → ')],
    ['Parallel suffix clusters', 'parallelSuffixClusters', ({ dir, stem, files }) => `\`${dir}/${stem}\` (${files.join(', ')})`],
    ['Duplicate basenames', 'duplicateBasenames', ({ basename, count, files }) => `\`${basename}\` in ${count} directories (${files.join(', ')})`],
    ['Deep relative imports', 'deepRelativeImports', ({ file, line, specifier }) => `\`${file}:${line}\` imports \`${specifier}\``],
    ['Unreferenced candidates (verify against dynamic imports)', 'unreferencedCandidates', (file) => `\`${file}\``],
  ];
  for (const [label, metric] of sections) {
    const total = metric === 'largeStyleFiles' ? report.largeStyleFileCount : report.summary[metric];
    let count = String(total);
    if (total > report[metric].length) {
      const shown = report[metric].length;
      count = metric === 'circularDependencies' ? `≥${total} (capped at ${shown}+)` : `${total} (showing ${shown} of ${total})`;
    }
    lines.push(`| ${label} | ${count} |`);
  }
  for (const [label, metric, format] of sections) {
    if (report[metric].length) lines.push('', `## ${label}`, ...report[metric].map((item) => `- ${format(item)}`));
  }
  if (report.directoryTotals.length) {
    lines.push('', '## Directory totals (direct files)');
    for (const { dir, lines: total, files } of report.directoryTotals) {
      lines.push(`- \`${dir}\` — ${total} lines in ${files} ${files === 1 ? 'file' : 'files'}`);
    }
  }
  if (report.compressedLines.length) {
    lines.push('', '## Compressed lines (Advisory)');
    for (const item of report.compressedLines) {
      lines.push(`- ${size(item)} — ${item.multiStatementLines} multi-statement, ${item.longLines}/${item.codeLines} long code lines`
        + ` (sample lines: ${item.sampleLines.join(', ')})`);
    }
  }
  if (report.thresholdGate) {
    const { status, violations, exemptedCount, exemptedFiles } = report.thresholdGate;
    lines.push('', `## Threshold gate: ${status}${failOnThreshold ? '' : ' (report only)'}`);
    if (report.changedSince) {
      const { ref, commit, files } = report.changedSince;
      lines.push(`Changed since ${ref} (${commit}): ${files.length} paths. Only the threshold gate is filtered.`);
    }
    for (const { rule, file, lines: total, limit, previousLines, from, to } of violations) {
      const before = previousLines == null ? '' : `${previousLines} → `;
      lines.push(rule === 'cycle-edge' ? `- cycle-edge: \`${from}\` → \`${to}\``
        : `- ${rule}: \`${file}\` (${before}${total} lines, limit ${limit})`);
    }
    lines.push(`Size exemptions: ${exemptedCount}`);
    for (const { file, reason } of exemptedFiles) lines.push(`- \`${file}\` (${reason})`);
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
  if (report.prose) {
    const { budgetBytes, budgetExceeded, files, symlinks, unresolvedSymlinks, summary } = report.prose;
    const budgetText = budgetBytes === null ? 'none' : `${summary.totalBytes} / ${budgetBytes} B (${budgetExceeded ? 'EXCEEDED' : 'OK'})`;
    lines.push('', '## Prose context tax', '',
      `Files: ${summary.filesTotal} | Total: ${summary.totalBytes} B (${summary.totalLines} lines)`
      + ` | Rules: ${summary.ruleBytes} B (${summary.ruleFiles})`
      + ` | Skills: ${summary.skillBytes} B (${summary.skillFiles})`
      + ` | Specs: ${summary.specBytes} B (${summary.specFiles})`
      + ` | Budget: ${budgetText}`);
    if (summary.duplicateRules || summary.bloatedAgents) {
      lines.push(`Flags: duplicate-rule ${summary.duplicateRules} | bloated-agents ${summary.bloatedAgents}`);
    }
    if (symlinks.length) {
      lines.push(`Symlink pointers (deduplicated): ${symlinks.map((file) => `\`${file}\``).join(', ')}`);
    }
    if (unresolvedSymlinks.length) {
      lines.push(`Unresolved symlinks (not counted): ${unresolvedSymlinks.map((file) => `\`${file}\``).join(', ')}`);
    }
    const shown = files.slice(0, report.thresholds.top);
    if (!files.length) {
      lines.push('No agent-facing prose files found.');
    } else if (shown.length) {
      lines.push('', '| Category | File | Bytes | Lines | Flags |', '| --- | --- | ---: | ---: | --- |');
      for (const item of shown) {
        lines.push(`| ${item.category} | \`${item.file}\` | ${item.bytes} | ${item.lines} | ${item.flags.length ? item.flags.join(', ') : '-'} |`);
      }
      if (files.length > shown.length) lines.push(`Showing ${shown.length} of ${files.length} prose files.`);
    } else {
      lines.push(`Showing 0 of ${files.length} prose files.`);
    }
    lines.push('Triage: Restates code (delete) | Mechanically enforceable (compile to gate, then delete) | Irreducible judgment (keep terse).');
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
  const numeric = new Map([
    ['--top', 'top'],
    ['--large-file-lines', 'largeFileLines'],
    ['--max-style-lines', 'maxStyleLines'],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') json = true;
    else if (arg === '--gates') options.gates = true;
    else if (arg === '--prose') options.prose = true;
    else if (arg === '--prose-budget-bytes') {
      const value = args[++index];
      if (!/^[1-9]\d*$/.test(value ?? '') || !Number.isSafeInteger(Number(value))) {
        throw new Error('--prose-budget-bytes requires a positive integer');
      }
      options.proseBudgetBytes = Number(value);
    } else if (arg === '--fail-on-threshold') options.failOnThreshold = true;
    else if (arg === '--changed-since') {
      const value = args[++index];
      if (!value || value.startsWith('-')) throw new Error('--changed-since requires a Git ref');
      options.changedSince = value;
    } else if (arg === '--baseline' || arg === '--write-baseline') {
      const value = args[++index];
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a file path`);
      if (baselinePath !== null || writePath !== null) {
        throw new Error('Specify only one --baseline or --write-baseline');
      }
      if (arg === '--baseline') baselinePath = value;
      else writePath = value;
    } else if (numeric.has(arg)) {
      const value = args[++index];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`${arg} requires a non-negative integer`);
      }
      options[numeric.get(arg)] = Number(value);
    } else if (!arg.startsWith('-') && targetDir === undefined) targetDir = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  const filename = writePath ?? baselinePath;
  const baseline = filename === null ? null : readBaseline(filename, { allowMissing: writePath !== null });
  const { report, current } = inspect(targetDir, options, filename, baseline);
  // All blocking gates run independently. Never tighten or create a baseline on a blocking failure.
  const blocked = report.ratchet?.status === 'regressed'
    || (options.failOnThreshold && report.thresholdGate.status === 'failed')
    || Boolean(report.prose?.budgetExceeded);
  if (writePath !== null && !blocked) writeBaseline(writePath, current, report.ratchet?.indeterminate ?? []);
  console.log(json ? JSON.stringify(report, null, 2) : markdown(report, options.failOnThreshold));
  if (blocked) process.exitCode = 2;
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
