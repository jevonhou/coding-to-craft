import fs from 'node:fs';
import { posix, relative, sep } from 'node:path';
import { walkFiles } from './entropy-core.mjs';
import {
  dynamic, invocation, join, lineAt, makeTargets, parseWorkflow, shellCommands, unquote,
} from './gate-parsers.mjs';

const configs = {
  eslint: /^(?:\.eslintrc(?:\..*)?|eslint\.config\..+)$/,
  biome: /^biome\.jsonc?$/,
  oxlint: /^(?:\.oxlintrc(?:\..*)?|oxlint\.json)$/,
  tsc: /^tsconfig\.json$/,
  ruff: /^\.?ruff\.toml$/,
  mypy: /^\.?mypy\.ini$/,
  pyright: /^pyrightconfig\.json$/,
  'golangci-lint': /^\.golangci\.(?:ya?ml|toml|json)$/,
  clippy: /^\.?clippy\.toml$/,
};
const workflowFile = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const managers = /^(?:npm|pnpm|yarn|bun)$/;
const shells = /^(?:bash|sh|zsh)$/;
const typecheck = /(?:^|[:-])type[-:]?check(?:$|[:-])/i;
const finding = (code, channel, level = 'advisory') => ({ code, channel, level });

function includesWorkspace(pattern, dir) {
  const escaped = pattern.replace(/^\.\//, '').replace(/[.+^$\x7b\x7d()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\0').replace(/\*\*/g, '\x01').replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]').replace(/\0/g, '(?:.*/)?').replace(/\x01/g, '.*');
  return new RegExp('^' + escaped + '/?$').test(dir);
}

function gateTarget(command, args, dir) {
  if (args.some((arg) => /^(?:--help|-h|--version|-V|--print-config|--showConfig|--init|--all|--listFilesOnly)(?:=|$)/.test(arg))) {
    return null;
  }
  if (command === 'tsc' && args.includes('-v')) return null;
  if (command === 'ruff' && !args.includes('check') && !(args.includes('format') && args.includes('--check'))) return null;
  if (command === 'biome' && !/^(?:check|lint|ci|format)$/.test(args[0])) return null;
  if (command === 'golangci-lint' && !args.includes('run')) return null;
  const option = { tsc: /^(?:--project|-p)(?:=|$)/, clippy: /^--manifest-path(?:=|$)/ }[command]
    ?? /^(?:--config(?:-file|-path|File)?|-c)(?:=|$)/;
  const index = args.findIndex((arg) => option.test(arg));
  const explicit = index < 0 ? [] : [join(dir, unquote(args[index].split(/=(.*)/s)[1] ?? args[index + 1] ?? ''))];
  if (command === 'clippy' && explicit.length) return ({ package: pkg }) => pkg === posix.dirname(explicit[0]);
  if (command === 'tsc' && (args.includes('--build') || args.includes('-b'))) {
    if (args.some((arg) => /^(?:--clean|--dry|-d)$/.test(arg))) return null;
    explicit.push(...args.filter((arg) => !arg.startsWith('-')).map((arg) => join(dir, arg)));
  } else if (command === 'tsc' && args.some((arg) => !arg.startsWith('-') && /\.[cm]?[jt]sx?$/.test(arg))) return null;
  return ({ package: pkg, config }) => explicit.length
    ? explicit.includes(config) || ((command === 'tsc' || command === 'biome') && explicit.includes(pkg)) : pkg === dir;
}

function hasShortFlag(args, flag) {
  return args.some((arg) => /^-[A-Za-z]+$/.test(arg) && arg.includes(flag));
}

export function scanGates(target) {
  const files = new Map([...walkFiles(target)].map((file) => [relative(target, file).split(sep).join('/'), file]));
  const read = (name) => fs.readFileSync(files.get(name), 'utf8');
  const checks = [];
  const packages = new Map();
  const makes = new Map();
  const workflows = new Map();
  const add = (dir, tool, config, intent = false) => checks.push({
    package: dir, tool, config, intent, local: [], ci: [],
  });
  for (const file of files.keys()) {
    const name = posix.basename(file);
    const dir = posix.dirname(file);
    for (const [tool, pattern] of Object.entries(configs)) {
      if (pattern.test(name)) add(dir, tool, file, tool === 'tsc' && /"composite"\s*:\s*true\b/.test(
        read(file).replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (part) => part.startsWith('/') ? '' : part)));
    }
    if (name === 'package.json') {
      const source = read(file);
      let manifest;
      try {
        manifest = JSON.parse(source);
      } catch {
        manifest = {};
      }
      const scripts = new Map(Object.entries(manifest?.scripts ?? {}).filter(([, value]) => typeof value === 'string')
        .map(([name, command]) => [name, { file, source: command,
          line: lineAt(source, source.indexOf(JSON.stringify(name), source.indexOf('"scripts"'))) }]));
      packages.set(dir, { manifest, scripts });
      if (manifest?.eslintConfig) add(dir, 'eslint', file + '#eslintConfig');
    } else if (name === 'pyproject.toml') {
      for (const tool of new Set([...read(file).matchAll(/^\s*\[tool\.(ruff|mypy|pyright)(?:\.[\w.-]+)?\]/gm)].map((m) => m[1]))) {
        add(dir, tool, file);
      }
    } else if (name === 'Cargo.toml' && /^\s*\[(?:workspace\.)?lints\.clippy\]/m.test(read(file))) add(dir, 'clippy', file);
    else if (/^(?:GNUmakefile|[Mm]akefile)$/.test(name)) makes.set(dir, makeTargets(file, read(file)));
    else if (workflowFile.test(file)) workflows.set(file, parseWorkflow(read(file)));
  }

  const triggeredWorkflows = [...workflows.entries()].filter(([, wf]) => !wf.reusableOnly);
  const rank = { unknown: 1, masked: 2, wired: 3 };
  const active = new Set();
  function follow(id, run) {
    if (active.has(id)) return;
    active.add(id);
    run();
    active.delete(id);
  }

  function record(channel, point, state, reason, selects) {
    for (const check of checks) {
      if (!selects(check)) continue;
      check[channel].push({ state, event: { file: point.file, line: point.line, reason } });
      if (point.origin) check[channel].push({ state, event: { ...point.origin, reason: 'Calls ' + point.file } });
    }
  }

  function workspaceScope(dir, selectors, all) {
    if (!all && !selectors.length) return [dir];
    const declared = packages.get(dir)?.manifest?.workspaces;
    const workspace = join(dir, 'pnpm-workspace.yaml');
    const patterns = Array.isArray(declared) ? declared : declared?.packages ?? (files.has(workspace)
      ? [...read(workspace).matchAll(/^\s*-\s*(.+)$/gm)].map((match) => unquote(match[1].trim())) : []);
    return [...packages].filter(([pkg, { manifest }]) => {
      if (pkg === dir || !pkg.startsWith(dir === '.' ? '' : dir + '/')) return false;
      const relativeDir = posix.relative(dir, pkg);
      if (selectors.some((selector) => selector === manifest?.name || join(dir, selector) === pkg)) return true;
      return patterns.some((pattern) => pattern[0] !== '!' && includesWorkspace(pattern, relativeDir))
        && !patterns.some((pattern) => pattern[0] === '!' && includesWorkspace(pattern.slice(1), relativeDir))
        && (all || selectors.some((selector) => includesWorkspace(selector, relativeDir)));
    }).map(([pkg]) => pkg);
  }

  function runMake(dir, name, channel, masked, origin, forceUnknown = false) {
    const target = makes.get(dir)?.targets.get(name);
    if (!target) return;
    follow('make:' + dir + ':' + name, () => {
      for (const dep of target.deps) runMake(dir, dep, channel, masked, origin, forceUnknown);
      if (target.oneShell && target.recipes.length) {
        const first = target.recipes[0];
        trace({ ...first, source: target.recipes.map(({ source }) => source).join('\n') }, dir, channel, masked, origin, false, forceUnknown);
      } else for (const recipe of target.recipes) trace(recipe, dir, channel, masked, origin, false, forceUnknown);
    });
  }

  function runScript(dir, name, channel, masked, origin, forceUnknown = false) {
    const script = packages.get(dir)?.scripts.get(name);
    if (!script) return;
    if (typecheck.test(name) && !/(?:--project|-p|-b|--build)\b/.test(script.source)) for (const check of checks) {
      if (check.package === dir && check.tool === 'tsc') check.intent = true;
    }
    follow('package:' + script.file + ':' + name, () => trace(script, dir, channel, masked, origin, false, forceUnknown));
  }

  function runWorkflow(file, conditional = false, origin = null) {
    const wf = workflows.get(file);
    if (!wf) return;
    follow('workflow:' + file, () => {
      for (const { source, line, cwd, masked, failFast, conditional: stepCond } of wf.runs) {
        trace({ file, source, line }, join('.', cwd), 'ci', masked, origin, failFast, conditional || stepCond);
      }
      for (const call of wf.calls) {
        runWorkflow(call.file, conditional || call.conditional, origin ?? { file, line: call.line });
      }
    });
  }

  function trace(point, dir, channel, masked = false, origin = null, initialFailFast = true, forceUnknown = false) {
    const commands = shellCommands(point.source);
    const uncertain = (cwd, at, broad = false) => record(channel, at, 'unknown', 'Opaque command or scope',
      (check) => check.package === cwd || (broad && (cwd === '.' || check.package.startsWith(cwd + '/'))));
    if (dynamic.test(dir) || commands.some(({ args }) => /^(?:(?:if|then|for|while|case|until|function)$|[({]|\w+\(\))/.test(args[0]))) {
      uncertain(dynamic.test(dir) ? '.' : dir, { ...point, origin }, dynamic.test(dir));
      return;
    }
    let ignored = false;
    let followed = false;
    for (let index = commands.length - 1; index >= 0; index -= 1) {
      const { next } = commands[index];
      const fallback = commands[index + 1]?.args ?? [];
      const noop = fallback.length === 1 && (fallback[0] === 'true' || (next === '||' && fallback[0] === ':'));
      commands[index].ignored = ignored = (next === '&&' && ignored) || ((next === '||' || next === ';') && noop);
      commands[index].followed = followed = (next === ';' || next === '\n') ? index < commands.length - 1
        : next === '&&' && followed;
    }
    let failFast = initialFailFast;
    for (const [index, { args: words, offset, next, ignored, followed }] of commands.entries()) {
      const args = words.map(unquote);
      let isExec = false;
      while (/^(?:env|exec|[A-Za-z_]\w*=.*)$/.test(args[0])) {
        if (args[0] === 'exec') isExec = true;
        args.shift();
      }
      let script = args.shift() ?? '';
      let command = posix.basename(script);
      let cwd = dir;
      const at = { file: point.file, line: point.line + lineAt(point.source, offset) - 1, origin };
      const caller = origin ?? { file: at.file, line: at.line };
      const soft = masked || point.masked || ignored || (!failFast && followed && !isExec);
      if (command === 'set') {
        if (args.includes('+e') || args.join(' ') === '+o errexit') failFast = false;
        if (/^-[euxo]*e[euxo]*$/.test(args[0]) || args.join(' ') === '-o errexit') failFast = true;
        continue;
      }
      if (/^(?:echo|printf|test|true|false|:|\[)$/.test(command)) continue;
      if (command === 'node' && args.includes('--test')) continue;
      if ((next === '||' && !ignored) || /^[|&]$/.test(next) || /^(?:\||\|\|)$/.test(commands[index - 1]?.next)
          || dynamic.test(command)) { uncertain(dir, at); continue; }
      if (command === 'cd') {
        if (args.length !== 1 || dynamic.test(args[0])) { uncertain(dir, at, true); return; }
        dir = join(dir, args[0]);
        continue;
      }
      if (command === 'make' || managers.test(command)) {
        const call = invocation(command, args, dir);
        if (dynamic.test(call.dir) || call.selectors.some((value) => dynamic.test(value))) { uncertain(dir, at, true); continue; }
        const [verb, ...rest] = call.rest;
        if (command === 'make') {
          const makeShortFlag = (flag) => call.rest.some((arg) => new RegExp(`^-[BdeiknpqrsStvw]*${flag}[BdeiknpqrsStvw]*$`).test(arg));
          if (call.rest.some((name) => /^(?:--dry-run|--just-print|--recon|--question)$/.test(name))
              || makeShortFlag('n') || makeShortFlag('q')) continue;
          if (call.rest.some((name) => dynamic.test(name) || /^(?:-f|--file)/.test(name))) {
            uncertain(call.dir, at);
            continue;
          }
          const names = call.rest.filter((name) => !name.startsWith('-') && !name.includes('='));
          if (!names.length) {
            const first = makes.get(call.dir)?.defaultTarget;
            if (first) names.push(first);
          }
          const ignore = soft || call.rest.some((name) => /^(?:-i|--ignore-errors)$/.test(name)) || makeShortFlag('i');
          for (const name of names) runMake(call.dir, name, channel, ignore, caller, forceUnknown);
          continue;
        }
        if (!/^(?:exec|dlx|x)$/.test(verb)) {
          const name = verb === 'run' || verb === 'run-script' ? rest[0] : verb;
          for (const pkgDir of workspaceScope(call.dir, call.selectors, call.all)) {
            if (dynamic.test(name)) uncertain(pkgDir, at);
            else runScript(pkgDir, name, channel, soft, caller, forceUnknown);
          }
          continue;
        }
        if (call.selectors.length || call.all) { uncertain(call.dir, at, true); continue; }
        cwd = call.dir;
        command = rest.shift();
        args.splice(0, args.length, ...rest);
      } else if (/^(?:npx|uv|poetry|pipx|uvx)$/.test(command)) {
        while (/^(?:run|-y|--yes|--no-install)$/.test(args[0])) args.shift();
        command = args.shift();
      } else if (/^python(?:3(?:\.\d+)?)?$/.test(command) && args[0] === '-m') {
        args.shift();
        command = args.shift();
      } else if (command === 'cargo' && args[0] === 'clippy') command = args.shift();

      let shellFailFast = false;
      const explicitShell = shells.test(command) || command === 'source' || command === '.';
      if (explicitShell) {
        shellFailFast = command === 'source' || command === '.' ? failFast
          : hasShortFlag(args, 'e') || args.join(' ').includes('-o errexit');
        script = args.includes('-c') ? '' : args.find((arg) => !arg.startsWith('-'));
      }
      if (/\.sh$/.test(script) && !dynamic.test(script) && files.has(join(cwd, script))) {
        const file = join(cwd, script);
        const source = read(file);
        const shebangE = /^#![^\n]*\b(?:bash|sh|zsh)\s+-[A-Za-z]*e/.test(source);
        const nextFailFast = explicitShell ? shellFailFast : shebangE;
        follow('shell:' + file, () => trace({ file, line: 1, source }, cwd, channel, soft, caller, nextFailFast, forceUnknown));
      } else if (Object.hasOwn(configs, command)) {
        if (args.some((arg) => dynamic.test(arg))) { uncertain(cwd, at, true); continue; }
        const match = gateTarget(command, args, cwd);
        if (!match) continue;
        if (command === 'tsc' && (channel === 'ci' || args.includes('--noEmit'))) for (const check of checks) {
          if (check.tool === 'tsc' && match(check)) check.intent = true;
        }
        const mask = soft || args.includes('--exit-zero');
        const state = forceUnknown ? 'unknown' : mask ? 'masked' : 'wired';
        const reason = forceUnknown ? command + ' runs conditionally'
          : command + (mask ? ' runs with failure masking' : ' runs');
        record(channel, at, state, reason, (check) => check.tool === command && match(check));
      } else if (shells.test(command) || /^(?:!|eval|source|node|tsx|python[23]?|turbo|nx|just|task|tox|nox|xargs|cross-env)$/.test(command)
          || /[\\/]/.test(script) || /(?:^|[-:_])(?:lint|check|verify|quality)(?:$|[-:_])/.test(command)) uncertain(cwd, at);
    }
  }

  const hasCiWorkflows = triggeredWorkflows.length > 0;
  const summary = { totalChecks: checks.length, unwired: 0, softMasked: 0, unknown: 0, advisory: 0 };
  if (!checks.length) return { version: 1, hasCiWorkflows, summary, checks };
  for (const [dir, { scripts }] of packages) for (const name of scripts.keys()) runScript(dir, name, 'local');
  for (const [dir, { targets }] of makes) for (const name of targets.keys()) runMake(dir, name, 'local');
  for (const [file] of triggeredWorkflows) runWorkflow(file);

  const state = (events, absent) => events.reduce((status, hit) => rank[hit.state] > (rank[status] ?? 0) ? hit.state : status, absent);
  const reports = checks.map(({ package: pkg, tool, config, intent, local: localHits, ci: ciHits }) => {
    let local = state(localHits, 'unwired');
    const ci = state(ciHits, hasCiWorkflows ? 'unwired' : 'not-configured');
    const findings = [];
    if (local === 'unwired' && (ci === 'wired' || ci === 'masked')) local = 'manual-only';
    const channel = (value) => local === value && ci === value ? 'both' : local === value ? 'local' : 'ci';
    if (local === 'masked' || ci === 'masked') {
      if (local === 'masked') findings.push(finding('soft-masked', 'local', 'debt'));
      if (ci === 'masked') findings.push(finding('soft-masked', 'ci', 'debt'));
      summary.softMasked += 1;
    }
    if (local === 'unknown' || ci === 'unknown') {
      findings.push(finding('unknown', channel('unknown')));
      summary.unknown += 1;
    }
    const ideOnlyTsconfig = tool === 'tsc' && !intent
      && local === 'unwired' && (ci === 'unwired' || ci === 'not-configured');
    if (ideOnlyTsconfig) {
      findings.push(finding('verify-typecheck', 'both'));
      summary.advisory += 1;
    } else if (local === 'unwired' || ci === 'unwired') {
      if (local === 'unwired') findings.push(finding('unwired', 'local', 'debt'));
      if (ci === 'unwired') findings.push(finding('unwired', 'ci', 'debt'));
      summary.unwired += 1;
    }
    const evidence = [...new Map([...localHits, ...ciHits].map(({ event }) => [JSON.stringify(event), event])).values()];
    return { package: pkg, tool, config, local, ci, findings, evidence };
  });
  return { version: 1, hasCiWorkflows, summary, checks: reports };
}
