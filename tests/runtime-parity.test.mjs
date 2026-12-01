import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectEntropy } from '../skills/craft-architecture/scripts/scan-entropy.mjs';

const inspectGates = (root) => inspectEntropy(root, { gates: true }).gates;
const workflow = (command) => 'jobs:\n  lint:\n    steps:\n      - run: |\n' +
  command.split('\n').map((line) => '          ' + line).join('\n') + '\n';
const ciState = (root, config = 'eslint.config.mjs') => inspectGates(root).checks.find((check) => check.config === config).ci;
const fakeEslint = {
  'bin/eslint': '#!/bin/sh\nprintf "fake-eslint invoked\\n"\nexit 17\n',
  'bin/eslint.cmd': '@echo fake-eslint invoked\r\n@exit /b 17\r\n',
};

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'craft-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(root, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return root;
}

function checkRuntime(t, root, command, verdict, exitCode) {
  if (exitCode === undefined) return;
  const env = {
    ...process.env, BASH_ENV: '', CDPATH: '', NPM_CONFIG_IGNORE_SCRIPTS: undefined, npm_config_ignore_scripts: undefined,
    npm_config_userconfig: path.join(root, 'user.npmrc'), npm_config_globalconfig: path.join(root, 'global.npmrc'),
  };
  const bash = (code) => spawnSync('bash', ['-c', code], { cwd: root, encoding: 'utf8', env });
  const tool = command.split(' ')[0];
  const available = bash(tool === 'make' ? 'make --version' : 'command -v ' + tool);
  if (available.status !== 0 || (tool === 'make' && !available.stdout.startsWith('GNU Make'))) {
    t.skip(tool === 'make' ? 'GNU Make and Bash are required' : 'Bash and ' + tool + ' must be available');
    return;
  }
  fs.chmodSync(path.join(root, 'bin/eslint'), 0o755);
  const runtime = bash('export PATH="$PWD/bin:$PATH"; ' + command);
  assert.equal(runtime.status, exitCode, runtime.stderr);
  assert.equal(runtime.stdout.includes('fake-eslint invoked'), verdict !== 'unwired', runtime.stdout);
}

test('shell gate verdicts agree with Bash exit codes and reachable commands', async (t) => {
  for (const [body, verdict, code, setup, runner = 'bash -e'] of [
    ['eslint . && echo ok\necho done', 'masked', 0],
    ['eslint . && echo ok', 'wired', 17],
    ['eslint .; true', 'wired', 17],
    ['eslint .; true', 'masked', 0, undefined, 'bash'],
    ['eslint .; exit', 'wired', 17, undefined, 'bash'],
    ['eslint . && echo ok; exit "$?"', 'wired', 17],
    ['eslint . || true', 'masked', 0],
    ['eslint . || :', 'masked', 0],
    ['exit 0; if true; then eslint .; fi', 'unwired', 0],
    ['exec true; eslint .', 'unwired', 0],
    ['exec 3>&1; eslint .', 'wired', 17],
    ['false && eslint . && eslint .; true', 'unwired', 0],
    ["cat <<'ONE' <<\"TWO\" <<-THREE\neslint .\nONE\neslint .\nTWO\n\teslint .\n\tTHREE", 'unwired', 0, undefined, 'workflow'],
    ["cat <<EOF\neslint .\nEOF\ncat <<< '<< lint'; eslint .", 'wired', 17],
    ['cat <<$DELIMITER\neslint .\n$DELIMITER', 'unknown'],
    ['cat <<EOF\neslint .', 'unknown'],
    ['source ./setup.sh\neslint .; true', 'masked', 0, 'set +e'],
    ['. ./setup.sh\neslint .; true', 'wired', 17, 'set -e', 'bash'],
    ['source ./setup.sh\neslint .', 'unwired', 0, 'exit 0'],
    ['source ./setup.sh', 'unwired', 0, 'return 0\neslint .'],
    ['source ./setup.sh\neslint .', 'unwired', 1, 'return 1'],
    ['source ./setup.sh\neslint .', 'unknown', undefined, 'eval "$SETTINGS"'],
    ['. "$SETUP"\neslint .', 'unknown'],
    ['. ./missing.sh\neslint .', 'unknown'],
    ['bash ./setup.sh\neslint .', 'wired', 17, 'cd sub\nset +e\nexit 0'],
    ['./setup.sh\neslint .', 'wired', 17, 'cd sub\nset +e\nexit 0'],
    ['source ./setup.sh\neslint .', 'wired', 17, 'cd sub'],
  ]) {
    await t.test(runner + ' - ' + body.split('\n').join(' / '), (caseTest) => {
      const command = (runner === 'workflow' ? 'bash -e' : runner) + ' ./check.sh';
      const config = setup === 'cd sub' ? 'sub/eslint.config.mjs' : 'eslint.config.mjs';
      const root = fixture(caseTest, {
        ...fakeEslint, [config]: '', 'check.sh': body + '\n', 'sub/.keep': '',
        'setup.sh': '#!/bin/sh\n' + (setup ?? ''), '.github/workflows/check.yml': workflow(runner === 'workflow' ? body : command),
      });
      fs.chmodSync(path.join(root, 'setup.sh'), 0o755);
      assert.equal(ciState(root, config), verdict);
      checkRuntime(caseTest, root, command, verdict, code);
    });
  }
});

test('YAML outer comments do not leak into block scalar run commands', (t) => {
  const root = fixture(t, {
    'eslint.config.mjs': '',
    '.github/workflows/check.yml': 'on: push\njobs:\n  lint:\n    steps:\n      - run: |\n          echo OK\n        # eslint .\n',
  });
  assert.equal(ciState(root), 'unwired');
});

test('Make recipe masking and default file precedence agree with GNU Make', async (t) => {
  for (const [file, rule, verdict, code] of [
    ['GNUmakefile', '.IGNORE: ./check unused\ncheck:\n\t@eslint .\n', 'masked', 0],
    ['GNUmakefile', '.IGNORE:\n.IGNORE: other\ncheck:\n\t@eslint .\n', 'wired', 2],
    ['GNUmakefile', '.IGNORE: check\ncheck: dep\n\t@true\ndep:\n\t@eslint .\n', 'wired', 2],
    ['makefile', '.IGNORE:\ncheck: dep\ndep:\n\t@eslint .\n', 'masked', 0],
  ]) {
    await t.test(file + ' ' + rule.split('\n')[0] + ' ' + verdict, (caseTest) => {
      const root = fixture(caseTest, {
        ...fakeEslint, [file]: rule, 'eslint.config.mjs': '',
        '.github/workflows/check.yml': workflow('make'),
      });
      try {
        fs.writeFileSync(path.join(root, 'Makefile'), 'check:\n\t@true\n', { flag: 'wx' });
      } catch (error) {
        if (file !== 'makefile' || error.code !== 'EEXIST') throw error;
      }
      assert.equal(ciState(root), verdict);
      checkRuntime(caseTest, root, 'make', verdict, code);
    });
  }
});

test('npm lifecycle hooks, workspace .npmrc precedence, and failing stages agree with npm exit codes', async (t) => {
  for (const [command, verdict, code, npmrc = '', scripts = null] of [
    ['npm --silent --loglevel=error --userconfig ./.npmrc run check', 'wired', 17],
    ['npm --silent --loglevel error test', 'wired', 17],
    ['npm --silent --ignore-scripts test', 'unwired', 0],
    ['npm --silent test', 'unwired', 0, 'ignore-scripts=true\n'],
    ['npm --silent --ignore-scripts=false test', 'wired', 17, 'ignore-scripts=true\n'],
    ['npm --silent test', 'unwired', 1, '', { test: 'exit 1', posttest: 'eslint .' }],
    ['npm --silent test', 'unwired', 1, '', { pretest: 'exit 1', test: 'eslint .' }],
    ['npm -s --quiet -q --if-present --no-audit --no-fund --userconfig=./.npmrc t', 'wired'],
    ['npm --unrecognized test', 'unknown'],
    ['pnpm run test', 'unwired'], ['yarn test', 'unwired'], ['bun run test', 'unwired'],
  ]) {
    await t.test(command + (npmrc ? ' with project config' : '') + (scripts ? ' failing stage' : ''), (caseTest) => {
      const root = fixture(caseTest, {
        ...fakeEslint, '.npmrc': npmrc, 'eslint.config.mjs': '',
        'package.json': JSON.stringify({
          scripts: scripts ?? {
            precheck: 'eslint .', check: 'echo check',
            pretest: 'echo pretest', test: 'echo test', posttest: 'eslint .',
          },
        }),
        '.github/workflows/check.yml': workflow(command),
      });
      assert.equal(ciState(root), verdict);
      checkRuntime(caseTest, root, command, verdict, code);
    });
  }
  await t.test('root .npmrc ignore-scripts suppresses workspace posttest hook', (caseTest) => {
    const root = fixture(caseTest, {
      ...fakeEslint, '.npmrc': 'ignore-scripts=true\n',
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'packages/app/eslint.config.mjs': '',
      'packages/app/package.json': JSON.stringify({ name: 'app', scripts: { test: 'echo ok', posttest: 'eslint .' } }),
      '.github/workflows/check.yml': workflow('npm --silent -w packages/app test'),
    });
    assert.equal(ciState(root, 'packages/app/eslint.config.mjs'), 'unwired');
    checkRuntime(caseTest, root, 'npm --silent -w packages/app test', 'unwired', 0);
  });
});
