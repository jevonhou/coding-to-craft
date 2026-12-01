import { posix } from 'node:path';

export const dynamic = /\$\{|\$[\w(@*?]|\x60/;
export const join = (dir, file) => posix.join(posix.isAbsolute(file) ? '' : dir, file).replace(/(.)\/$/, '$1');
export const lineAt = (source, offset) => source.slice(0, offset).split('\n').length;

export function unquote(value) {
  return /^(['"])[\s\S]*\1$/.test(value) ? value.slice(1, -1) : value;
}

export function yamlScalar(raw) {
  raw = raw.trimEnd().replace(/^('(?:[^']|'')*'|"(?:\\.|[^"\\])*")\s+#.*$/, '$1');
  const value = unquote(raw);
  if (raw.startsWith("'") && raw !== value) return value.replace(/''/g, "'");
  return raw.startsWith('"') && raw !== value ? value.replace(/\\(["\\nr])/g,
    (_, char) => ({ n: '\n', r: '\r' })[char] ?? char) : value;
}

function yamlGroups(rows, steps = false) {
  const groups = [];
  const indent = rows.find(({ text }) => text && !text.startsWith('#'))?.indent;
  for (const row of rows) {
    if (row.text && !row.text.startsWith('#') && row.indent === indent
        && row.text.startsWith('- ') === steps) {
      groups.push([steps ? { ...row, indent: row.indent + 2, text: row.text.slice(2) } : row]);
    } else if (groups.length) groups.at(-1).push(row);
  }
  return groups;
}

function yamlFields(rows) {
  const fields = new Map();
  for (const [row, ...children] of yamlGroups(rows)) {
    const match = /^(['"]?)([\w-]+)\1:(?:\s+(.*)|$)/.exec(row.text);
    if (match) fields.set(match[2], { line: row.line, raw: match[3] ?? '', children });
  }
  return fields;
}

function blockScalar(header, children) {
  const lines = children.map(({ raw }) => raw.trimStart());
  if (header[0] !== '>') return lines.join('\n');
  let out = '';
  let blankRun = 0;
  for (const line of lines) {
    if (!line) {
      blankRun += 1;
      continue;
    }
    if (out) out += blankRun > 0 ? '\n'.repeat(blankRun) : ' ';
    out += line;
    blankRun = 0;
  }
  return out;
}

function conditionState(raw) {
  if (!raw) return 'always';
  const inner = raw.replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1').trim();
  if (/^(?:false|0|''|"")$/i.test(inner)) return 'never';
  if (/^(?:true|success\(\)|always\(\))$/i.test(inner)) return 'always';
  return 'conditional';
}

function workflowTriggers(onField) {
  if (!onField) return [];
  const inline = onField.raw.replace(/\s+#.*$/, '').trim();
  if (inline) {
    if (inline.startsWith('[') && inline.endsWith(']')) {
      return inline.slice(1, -1).split(',').map((item) => yamlScalar(item.trim())).filter(Boolean);
    }
    if (inline.startsWith('{') && inline.endsWith('}')) {
      return [...inline.slice(1, -1).matchAll(/(?:^|,)\s*(['"]?)([\w-]+)\1\s*:/g)].map((m) => m[2]);
    }
    return [yamlScalar(inline)];
  }
  const items = onField.children.filter(({ text }) => text.startsWith('- '))
    .map(({ text }) => yamlScalar(text.slice(2).replace(/\s+#.*$/, '').trim()));
  return items.length ? items : [...yamlFields(onField.children).keys()];
}

export function parseWorkflow(source) {
  const rows = source.split(/\r?\n/).map((raw, index) => ({
    indent: raw.length - raw.trimStart().length, text: raw.trimStart(), raw, line: index + 1,
  }));
  const value = (field) => yamlScalar(field?.raw.replace(/\s+#.*$/, '').trim() ?? '');
  const defaults = (fields) => value(yamlFields(yamlFields(fields.get('defaults')?.children ?? [])
    .get('run')?.children ?? []).get('working-directory'));
  const defaultShell = (fields) => value(yamlFields(yamlFields(fields.get('defaults')?.children ?? [])
    .get('run')?.children ?? []).get('shell'));
  const workflow = yamlFields(rows);
  const triggers = workflowTriggers(workflow.get('on'));
  const reusableOnly = triggers.length > 0 && triggers.every((name) => name === 'workflow_call');
  const runs = [];
  const calls = [];
  for (const job of yamlFields(workflow.get('jobs')?.children ?? []).values()) {
    const fields = yamlFields(job.children);
    const jobCond = conditionState(value(fields.get('if')));
    if (jobCond === 'never') continue;
    const jobUses = value(fields.get('uses'));
    if (jobUses) {
      if (jobUses.startsWith('./.github/workflows/')) {
        calls.push({ file: join('.', jobUses), line: fields.get('uses').line, conditional: jobCond === 'conditional' });
      }
      continue;
    }
    const dir = defaults(fields) || value(fields.get('working-directory')) || defaults(workflow) || '.';
    const jobShell = defaultShell(fields) || defaultShell(workflow);
    const jobMask = value(fields.get('continue-on-error'));
    for (const step of yamlGroups(fields.get('steps')?.children ?? [], true)) {
      const stepFields = yamlFields(step);
      const stepCond = conditionState(value(stepFields.get('if')));
      if (stepCond === 'never') continue;
      const run = stepFields.get('run');
      const uses = stepFields.get('uses');
      const cwd = value(stepFields.get('working-directory')) || dir;
      const shell = value(stepFields.get('shell')) || jobShell;
      const stepMask = value(stepFields.get('continue-on-error'));
      const masked = jobMask === 'true' || stepMask === 'true';
      const conditional = jobCond === 'conditional' || stepCond === 'conditional';
      if (!run) {
        if (value(uses).startsWith('./')) {
          runs.push({ source: 'eval', line: uses.line, cwd, masked, failFast: true, conditional });
        }
        continue;
      }
      const style = /^[|>][1-9+-]{0,2}(?:\s*(?:#.*)?)?$/.test(run.raw);
      const block = style ? blockScalar(run.raw, run.children) : yamlScalar(run.raw);
      const opaque = (!masked && (dynamic.test(jobMask) || dynamic.test(stepMask)))
        || (shell && !/^(?:bash|sh|zsh)$/.test(shell));
      const failFast = !shell || shell === 'bash' || shell === 'sh';
      runs.push({ source: opaque ? 'eval' : block, line: run.line + Number(style), cwd, masked, failFast, conditional });
    }
  }
  return { reusableOnly, runs, calls };
}

export function makeTargets(file, source) {
  const targets = new Map();
  let defaultTarget = null;
  let explicitDefault = null;
  let recipes = [];
  const oneShell = /^\.ONESHELL\s*:/m.test(source);
  for (const match of source.matchAll(/(?:[^\n\\]|\\[^\n]|\\\n)+/g)) {
    const raw = match[0];
    const line = lineAt(source, match.index);
    if (raw.startsWith('\t')) {
      const command = /^[@+-]*/.exec(raw.trimStart())[0];
      recipes.push({ file, line, source: raw.trimStart().slice(command.length), masked: command.includes('-') });
      continue;
    }
    if (/^\s*(?:#|$)/.test(raw)) continue;
    const goal = /^\s*\.DEFAULT_GOAL\s*(?::|\+|\?)?=\s*([^\s#]+)/.exec(raw);
    if (goal) {
      explicitDefault = goal[1];
      recipes = [];
      continue;
    }
    const rule = /^([\w./%-][^\n:=]*):(?!=)([^#;]*)(?:;(.*))?/.exec(raw);
    recipes = [];
    if (!rule || rule[2].includes('=')) continue;
    const deps = rule[2].replace(/\\\r?\n/g, ' ').trim().split(/\s+/).filter((name) => name && name !== '|');
    if (rule[3]) recipes.push({ file, line, source: rule[3] });
    for (const name of rule[1].trim().split(/\s+/)) {
      targets.set(name, { deps, recipes, oneShell });
      if (!defaultTarget && !(name.startsWith('.') && !name.includes('/')) && !name.includes('%')) {
        defaultTarget = name;
      }
    }
  }
  return { targets, defaultTarget: explicitDefault ?? defaultTarget };
}

export function shellCommands(source) {
  const commands = [];
  let command = { args: [], offset: 0, next: '' };
  const tokens = /\\\r?\n|[^\S\n]+|#[^\n]*|&&|\|\||[;\n|&]|(?:'(?:[^']*)'|"(?:\\.|[^"\\])*"|\\[^\n]|[^\s;&|'"\\])+/g;
  for (const token of source.matchAll(tokens)) {
    const word = token[0];
    if (word !== '\n' && /^(?:\s|\\\r?\n|#)/.test(word)) continue;
    if (/^(?:&&|\|\||[;\n|&])$/.test(word)) {
      if (!command.args.length) continue;
      command.next = word;
      commands.push(command);
      command = { args: [], offset: 0, next: '' };
    } else {
      if (!command.args.length) command.offset = token.index;
      command.args.push(word);
    }
  }
  if (command.args.length) commands.push(command);
  return commands;
}

export function invocation(command, args, dir) {
  const rest = [];
  const selectors = [];
  let all = false;
  let execMode = false;
  for (let index = 0; index < args.length; index += 1) {
    const [flag, value] = args[index].split(/=(.*)/s);
    if (flag === '--') {
      rest.push(...args.slice(index + 1));
      break;
    }
    if (/^(?:--prefix|-C|--dir|--cwd|--directory)$/.test(flag)) dir = join(dir, unquote(value ?? args[++index] ?? ''));
    else if (/^(?:--workspace|--filter|-F)$/.test(flag) || (command === 'npm' && flag === '-w')
        || (command === 'yarn' && flag === 'workspace' && index === 0)) selectors.push(unquote(value ?? args[++index] ?? ''));
    else if (/^(?:--workspaces|--recursive|-r|-ws)$/.test(flag)) all = true;
    else if (execMode && /^(?:--package|-p)$/.test(flag)) {
      if (value === undefined) index += 1;
    } else if (execMode && /^(?:-y|--yes|--no)$/.test(flag)) continue;
    else {
      if (!rest.length && /^(?:exec|dlx|x)$/.test(flag)) execMode = true;
      rest.push(args[index]);
    }
  }
  return { dir, selectors, all, rest };
}
