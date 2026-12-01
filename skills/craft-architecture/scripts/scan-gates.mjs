import fs from 'node:fs';
import { posix, relative, sep } from 'node:path';
import { walkFiles } from './entropy-core.mjs';
import {
  dynamic, invocation, join, lineAt, makeTargets, normalizeMakeTarget, parseWorkflow, shellCommands, shellOptions, unquote,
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
const makefiles = ['GNUmakefile', 'makefile', 'Makefile'];
const npmAliases = new Map([['test', 'test'], ['t', 'test'], ['tst', 'test'],
  ['start', 'start'], ['stop', 'stop'], ['restart', 'restart']]);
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

export function scanGates(target) {
  const files = new Map([...walkFiles(target)].map((file) => [relative(target, file).split(sep).join('/'), file]));
  const read = (name) => fs.readFileSync(files.get(name), 'utf8');
  const checks = [];
  const packages = new Map();
  const npmrcs = new Map();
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
      } catch (error) {
        throw new Error(`Invalid JSON in ${file}: ${error.message}`);
      }
      const scripts = new Map(Object.entries(manifest?.scripts ?? {}).filter(([, value]) => typeof value === 'string')
        .map(([name, command]) => [name, { file, source: command,
          line: lineAt(source, source.indexOf(JSON.stringify(name), source.indexOf('"scripts"'))) }]));
      packages.set(dir, { manifest, scripts });
      if (manifest?.eslintConfig) add(dir, 'eslint', file + '#eslintConfig');
    } else if (name === '.npmrc') {
      const setting = [...read(file).matchAll(/^[ \t]*ignore-scripts[ \t]*=[ \t]*([^;#\r\n]*)/gm)].at(-1);
      if (setting) npmrcs.set(dir, /^true$/i.test(unquote(setting[1].trim())));
    } else if (name === 'pyproject.toml') {
      for (const tool of new Set([...read(file).matchAll(/^\s*\[tool\.(ruff|mypy|pyright)(?:\.[\w.-]+)?\]/gm)].map((m) => m[1]))) {
        add(dir, tool, file);
      }
    } else if (name === 'Cargo.toml' && /^\s*\[(?:workspace\.)?lints\.clippy\]/m.test(read(file))) add(dir, 'clippy', file);
    else if (makefiles.includes(name)) {
      const precedence = makefiles.indexOf(name);
      if (precedence < (makes.get(dir)?.precedence ?? makefiles.length)) {
        makes.set(dir, { ...makeTargets(file, read(file)), precedence });
      }
    } else if (workflowFile.test(file)) workflows.set(file, parseWorkflow(read(file)));
  }

  const triggeredWorkflows = [...workflows.entries()].filter(([, wf]) => !wf.reusableOnly);
  const rank = { unknown: 1, masked: 2, wired: 3 };
  const active = new Set();
  function follow(id, run) {
    if (active.has(id)) return;
    active.add(id);
    try {
      return run();
    } finally {
      active.delete(id);
    }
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

  function runMake(dir, rawName, channel, masked, origin, forceUnknown = false) {
    const name = normalizeMakeTarget(rawName);
    const make = makes.get(dir);
    const target = make?.targets.get(name);
    if (!target) return;
    follow('make:' + dir + ':' + name, () => {
      for (const dep of target.deps) runMake(dir, dep, channel, masked, origin, forceUnknown);
      const ignore = masked || make.ignoreAll || make.ignoredTargets.has(name);
      if (target.oneShell && target.recipes.length) {
        const first = target.recipes[0];
        trace({ ...first, source: target.recipes.map(({ source }) => source).join('\n') }, dir, channel, ignore, origin, false, forceUnknown);
      } else for (const recipe of target.recipes) trace(recipe, dir, channel, ignore, origin, false, forceUnknown);
    });
  }

  function runScript(dir, name, channel, masked, origin, forceUnknown = false) {
    const script = packages.get(dir)?.scripts.get(name);
    if (!script) return null;
    if (typecheck.test(name) && !/(?:--project|-p|-b|--build)\b/.test(script.source)) for (const check of checks) {
      if (check.package === dir && check.tool === 'tsc') check.intent = true;
    }
    return follow('package:' + script.file + ':' + name, () => trace(script, dir, channel, masked, origin, false, forceUnknown));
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

  function trace(point, dir, channel, masked, origin, failFast, forceUnknown, sourceCall = {}) {
    const commands = shellCommands(point.source);
    const uncertain = (cwd, at, broad = false) => record(channel, at, 'unknown', 'Opaque command or scope',
      (check) => check.package === cwd || (broad && (cwd === '.' || check.package.startsWith(cwd + '/'))));
    const opaque = (at) => {
      uncertain(dynamic.test(dir) ? '.' : dir, at, true);
      return { dir, failFast: null, exited: false };
    };
    if (!commands || dynamic.test(dir)) return opaque({ ...point, origin });
    let exited = false;
    let returned = false;
    let failed = false;
    let status;
    for (const [index, { args: words, offset, next, redirected, ignored, followed }] of commands.entries()) {
      if (exited || returned) break;
      const previous = commands[index - 1]?.next;
      const onSuccess = previous === '&&';
      const onFailure = previous === '||';
      if ((onSuccess && status === false) || (onFailure && status === true)) continue;
      const conditional = (onSuccess || onFailure) && status === undefined;
      const isolated = previous === '|' || next === '|' || next === '&';
      const args = words.map(unquote);
      let isExec = false;
      while (/^(?:env|exec|[A-Za-z_]\w*=.*)$/.test(args[0])) {
        if (args.shift() !== 'exec') continue;
        isExec = true;
        while (/^(?:-[acl]+|--)$/.test(args[0])) {
          const flag = args.shift();
          if (flag === '--') break;
          if (flag.includes('a')) args.shift();
        }
      }
      let script = args.shift() ?? '';
      let command = posix.basename(script);
      let cwd = dir;
      const at = { file: point.file, line: point.line + lineAt(point.source, offset) - 1, origin };
      const caller = origin ?? { file: at.file, line: at.line };
      const exempt = sourceCall.exempt || next === '&&' || next === '||';
      const replacesShell = isExec && Boolean(command);
      const maskedByCaller = masked || point.masked;
      const soft = maskedByCaller || (!replacesShell && (ignored || sourceCall.ignored
        || (followed && (!failFast || exempt)) || (sourceCall.followed && (!failFast || sourceCall.exempt))));
      if (!conditional && !isolated && (replacesShell || script === 'exit')) {
        exited = true;
        if (script === 'exit') {
          if (args[0] !== undefined && /^\d+$/.test(args[0])) failed = Number(args[0]) !== 0;
          else if (args[0] === undefined || args[0] === '$?') failed = status === false;
        }
      }
      if (script === 'return' && sourceCall.sourced) {
        if (conditional || isolated || (args[0] !== undefined && !/^\d+$/.test(args[0]) && args[0] !== '$?')) {
          return opaque(at);
        }
        failed = args[0] === undefined || args[0] === '$?' ? status === false : Number(args[0]) !== 0;
        returned = true;
        break;
      }
      status = undefined;
      if (script === 'false' && (!conditional || onSuccess)) status = false;
      if (!redirected && /^(?:true|:)$/.test(script) && (!conditional || onFailure)) status = true;
      if (!command || script === 'exit') continue;
      if (command === 'set') {
        const options = shellOptions(args);
        if (!isolated && options.failFast !== undefined) {
          if (conditional && failFast !== options.failFast) return opaque(at);
          failFast = options.failFast;
        }
        continue;
      }
      if (!conditional && !isolated && status === false && failFast && !exempt) {
        exited = true;
        failed = true;
      }
      if (/^(?:echo|printf|test|true|false|:|\[)$/.test(command)) continue;
      if (command === 'node' && args.includes('--test')) continue;
      if (command === 'eval' || dynamic.test(script)
          || /^(?:(?:if|then|for|while|case|until|function)$|[({]|\w+\(\))/.test(words[0])) return opaque(at);
      if ((next === '||' && !ignored && !replacesShell) || isolated || (onFailure && conditional)) {
        if (command === 'source' || command === '.') return opaque(at);
        uncertain(dir, at);
        continue;
      }
      if (command === 'cd') {
        if (args.length !== 1 || dynamic.test(args[0]) || conditional) return opaque(at);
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
          const name = /^(?:run|run-script)$/.test(verb) ? rest[0] : command === 'npm' ? npmAliases.get(verb) : verb;
          for (const pkgDir of workspaceScope(call.dir, call.selectors, call.all)) {
            const pkg = packages.get(pkgDir);
            if (!name || name.startsWith('-') || dynamic.test(name)) uncertain(pkgDir, at);
            else if (pkg?.scripts.has(name)) {
              const rcIgnore = call.ignoreScripts ?? npmrcs.get(call.dir) ?? npmrcs.get(pkgDir) ?? false;
              const hooks = command === 'npm' && !rcIgnore;
              for (const scriptName of hooks ? ['pre' + name, name, 'post' + name] : [name]) {
                const outcome = runScript(pkgDir, scriptName, channel, soft, caller, forceUnknown);
                if (outcome?.failed) break;
              }
            } else if (!call.ifPresent) uncertain(pkgDir, at);
          }
          continue;
        }
        if (call.selectors.length || call.all || !rest[0] || /^-/.test(rest[0]) || dynamic.test(rest[0])) {
          uncertain(call.dir, at, true);
          continue;
        }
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

      const sourced = command === 'source' || command === '.';
      const shell = shells.test(command) ? shellOptions(args) : null;
      if (shell) script = shell.script;
      if (sourced) script = args[args[0] === '--' ? 1 : 0];
      if (/\.sh$/.test(script) && !dynamic.test(script) && files.has(join(cwd, script))) {
        const file = join(cwd, script);
        const source = read(file);
        const shebangE = /^#![^\n]*\b(?:bash|sh|zsh)\s+-[A-Za-z]*e/.test(source);
        const nextFailFast = sourced ? failFast : shell ? (shell.failFast ?? false) : shebangE;
        const continuation = sourced ? { sourced: true, exempt, followed: followed || sourceCall.followed,
          ignored: ignored || sourceCall.ignored } : undefined;
        const result = follow('shell:' + file, () => trace(
          { file, line: 1, source }, cwd, channel, sourced ? maskedByCaller : soft,
          caller, nextFailFast, forceUnknown, continuation));
        if (sourced) {
          if (!result || result.failFast === null || (conditional
              && (result.dir !== dir || result.failFast !== failFast || result.exited || result.returned))) return opaque(at);
          ({ dir, failFast, exited } = result);
          if (result.exited) failed = result.failed;
          else if (result.returned) {
            status = !result.failed;
            if (result.failed && !conditional && !isolated && failFast && !exempt) {
              exited = true;
              failed = true;
            }
          }
        }
      } else if (sourced) {
        return opaque(at);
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
      } else if (shells.test(command) || /^(?:!|node|tsx|python[23]?|turbo|nx|just|task|tox|nox|xargs|cross-env)$/.test(command)
          || /[\\/]/.test(script) || /(?:^|[-:_])(?:lint|check|verify|quality)(?:$|[-:_])/.test(command)) uncertain(cwd, at);
    }
    return { dir, failFast, exited, returned, failed: failed || (!exited && !returned && status === false) };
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
