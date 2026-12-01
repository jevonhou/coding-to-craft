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
    if (match) fields.set(match[2], { line: row.line, indent: row.indent, raw: match[3] ?? '', children });
  }
  return fields;
}

function blockScalar({ raw: header, indent, children }) {
  const width = /[1-9]/.exec(header.split('#')[0])?.[0];
  const firstContent = children.find(({ text, indent: rowIndent }) => text && rowIndent > indent);
  const margin = width ? indent + Number(width) : (firstContent?.indent ?? indent + 1);
  const lines = [];
  for (const { raw, text, indent: rowIndent } of children) {
    if (!text) {
      lines.push('');
      continue;
    }
    if (rowIndent < margin) break;
    lines.push(raw.slice(margin));
  }
  if (header[0] !== '>') return lines.join('\n');
  let out = '';
  let blankRun = 0;
  let previous = '';
  for (const line of lines) {
    if (!line) {
      blankRun += 1;
      continue;
    }
    const moreIndented = /^\s/.test(line) || /^\s/.test(previous);
    if (out) out += blankRun > 0 ? '\n'.repeat(blankRun) : (moreIndented ? '\n' : ' ');
    out += line;
    previous = line;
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
      const block = style ? blockScalar(run) : yamlScalar(run.raw);
      const opaque = (!masked && (dynamic.test(jobMask) || dynamic.test(stepMask)))
        || (shell && !/^(?:bash|sh|zsh)$/.test(shell));
      const failFast = !shell || shell === 'bash' || shell === 'sh';
      runs.push({ source: opaque ? 'eval' : block, line: run.line + Number(style), cwd, masked, failFast, conditional });
    }
  }
  return { reusableOnly, runs, calls };
}

export function normalizeMakeTarget(name) {
  return name.replace(/^(?:\.\/)+/, '') || '.';
}

export function makeTargets(file, source) {
  const targets = new Map();
  const ignoredTargets = new Set();
  let sawIgnore = false;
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
      explicitDefault = normalizeMakeTarget(goal[1]);
      recipes = [];
      continue;
    }
    const rule = /^([\w./%-][^\n:=]*):(?!=)([^#;]*)(?:;(.*))?/.exec(raw);
    recipes = [];
    if (!rule || rule[2].includes('=')) continue;
    const deps = rule[2].replace(/\\\r?\n/g, ' ').trim().split(/\s+/).filter((name) => name && name !== '|');
    const names = rule[1].trim().split(/\s+/);
    if (names.includes('.IGNORE')) {
      sawIgnore = true;
      for (const dep of deps) ignoredTargets.add(normalizeMakeTarget(dep));
    }
    if (rule[3]) recipes.push({ file, line, source: rule[3] });
    for (const rawName of names) {
      if (rawName === '.IGNORE') continue;
      const name = normalizeMakeTarget(rawName);
      targets.set(name, { deps: deps.map(normalizeMakeTarget), recipes, oneShell });
      if (!defaultTarget && !(name.startsWith('.') && !name.includes('/')) && !name.includes('%')) {
        defaultTarget = name;
      }
    }
  }
  return { targets, defaultTarget: explicitDefault ?? defaultTarget, ignoreAll: sawIgnore && ignoredTargets.size === 0, ignoredTargets };
}

function heredocDelimiter(word) {
  let delimiter = '';
  for (const [part] of word.matchAll(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^'"\\]+/g)) {
    if (part.startsWith("'")) delimiter += part.slice(1, -1);
    else if (part.startsWith('\\')) delimiter += part.slice(1);
    else {
      const quoted = part.startsWith('"');
      const value = quoted ? part.slice(1, -1) : part;
      if (/\$(?:[\w{(@*?#!$-]|\[)|\x60/.test(value.replace(/\\[\s\S]/g, ''))) return null;
      if (!quoted && /[()]/.test(value)) return null;
      delimiter += quoted ? value.replace(/\\([$"\\\x60])/g, '$1') : value;
    }
  }
  return delimiter;
}

function skipHeredoc(source, start, { delimiter, stripTabs }) {
  while (start < source.length) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    const line = source.slice(start, end).replace(/\r$/, '');
    if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) return Math.min(end + 1, source.length);
    if (newline === -1) break;
    start = end + 1;
  }
  return -1;
}

export function shellCommands(source) {
  const commands = [];
  const heredocs = [];
  let command = { args: [], offset: null, next: '', redirected: false };
  let redirect = '';
  const tokens = /\\\r?\n|[^\S\r\n]+|#[^\n]*|&&|\|\||(?<redirect>&>>?|\d*(?:<<<|<<-?|<>|<&|>>|>&|>\||[<>]))|[;|&]|\r?\n|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[^\n]|[^\s;&|<>'"\\])+/y;
  while (tokens.lastIndex < source.length) {
    const token = tokens.exec(source);
    if (!token) return null;
    const word = token[0] === '\r\n' ? '\n' : token[0];
    if (word !== '\n' && /^(?:\s|\\\r?\n|#)/.test(word)) continue;
    if (/^(?:&&|\|\||[;\n|&])$/.test(word)) {
      if (redirect) return null;
      if (command.offset !== null) {
        command.next = word;
        commands.push(command);
        command = { args: [], offset: null, next: '', redirected: false };
      }
      // Here-documents are read in redirect order after the physical command line.
      if (word === '\n') for (const heredoc of heredocs.splice(0)) {
        const end = skipHeredoc(source, tokens.lastIndex, heredoc);
        if (end === -1) return null;
        tokens.lastIndex = end;
      }
    } else if (token.groups.redirect) {
      if (redirect) return null;
      redirect = word;
      command.offset ??= token.index;
      command.redirected = true;
    } else if (redirect) {
      if (/^\d*<<-?$/.test(redirect)) {
        const delimiter = heredocDelimiter(word);
        if (delimiter === null) return null;
        heredocs.push({ delimiter, stripTabs: redirect.endsWith('-') });
      }
      redirect = '';
    } else {
      command.offset ??= token.index;
      command.args.push(word);
    }
  }
  if (redirect || heredocs.length) return null;
  if (command.offset !== null) commands.push(command);
  let followed = false;
  let ignored = false;
  for (let index = commands.length - 1; index >= 0; index -= 1) {
    const current = commands[index];
    const after = commands[index + 1];
    const next = current.next;
    const [verb = '', status] = after?.args ?? [];
    const preservesStatus = unquote(verb) === 'exit' && !after.redirected && (status === undefined || /^\$\?$|^"\$\?"$/.test(status));
    const andOr = next === '&&' || next === '||';
    followed = andOr ? followed : Boolean(after && !preservesStatus && /^[;\n]$/.test(next));
    ignored = next === '&&' ? ignored
      : next === '||' && !after?.redirected && after?.args.length === 1 && /^(?:true|:)$/.test(unquote(verb));
    Object.assign(current, { followed, ignored });
  }
  return commands;
}

export function shellOptions(args) {
  let failFast;
  let index = 0;
  for (; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--') { index += 1; break; }
    if (/^--(?:noprofile|norc)$/.test(option)) continue;
    if (!/^[+-][A-Za-z]+$/.test(option)) break;
    const enable = option.startsWith('-');
    if (enable && option.includes('c')) return { failFast };
    if (option.includes('e')) failFast = enable;
    if (option.includes('o') && args[++index] === 'errexit') failFast = enable;
  }
  return { failFast, script: args[index] };
}

export function invocation(command, args, dir) {
  const rest = [];
  const selectors = [];
  let all = false;
  let execMode = false;
  let ignoreScripts;
  let ifPresent = false;
  for (let index = 0; index < args.length; index += 1) {
    const [flag, value] = args[index].split(/=(.*)/s);
    if (flag === '--') {
      rest.push(...args.slice(index + 1));
      break;
    }
    if (/^(?:--prefix|-C|--dir|--cwd|--directory)$/.test(flag)) dir = join(dir, unquote(value ?? args[++index] ?? ''));
    else if (/^(?:--workspace|--filter|-F)$/.test(flag) || (command === 'npm' && flag === '-w')
        || (command === 'yarn' && flag === 'workspace' && !rest.length)) selectors.push(unquote(value ?? args[++index] ?? ''));
    else if (/^(?:--workspaces|--recursive|-r|-ws)$/.test(flag)) all = true;
    else if (command !== 'make' && /^(?:--silent|-s|--quiet|-q|--if-present|--no-audit|--no-fund|--ignore-scripts)$/.test(flag)) {
      if (flag === '--ignore-scripts') ignoreScripts = value !== 'false';
      if (flag === '--if-present') ifPresent = value !== 'false';
    } else if (command !== 'make' && /^(?:--loglevel|--userconfig)$/.test(flag)) {
      if (value === undefined) index += 1;
    } else if (execMode && /^(?:--package|-p)$/.test(flag)) {
      if (value === undefined) index += 1;
    } else if (execMode && /^(?:-y|--yes|--no)$/.test(flag)) continue;
    else {
      if (!rest.length && /^(?:exec|dlx|x)$/.test(flag)) execMode = true;
      rest.push(args[index]);
    }
  }
  return { dir, selectors, all, rest, ignoreScripts, ifPresent };
}
