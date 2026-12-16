import { spawnSync } from 'node:child_process';
import { sizeExemption, sizeRule } from './entropy-core.mjs';
import { countLines } from './source-signals.mjs';

function git(cwd, args, message) {
  const { error, status, stdout, stderr } = spawnSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(message ?? `git ${args[0]}: ${stderr.trim()}`);
  return stdout;
}

function paths(output) {
  return output ? output.slice(0, -1).split('\0') : [];
}

export function changedSince(target, ref) {
  const outside = '--changed-since requires a Git working tree';
  if (git(target, ['rev-parse', '--is-inside-work-tree'], outside).trim() !== 'true') throw new Error(outside);
  const commit = git(target, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
    `Invalid Git ref for --changed-since: ${ref}`).trim();

  // Compare the current worktree directly with the pinned commit, including staged edits.
  // Raw records retain the original blob even across a rename. Paths are relative to target.
  const records = paths(git(target, ['-c', 'diff.renames=true', 'diff', '--raw', '-z', '--relative', '--no-abbrev',
    '--no-ext-diff', '--no-textconv', '--find-renames', commit, '--', '.']));
  const originals = new Map();
  const deletedOrMovedOldPaths = new Set();
  for (let i = 0; i < records.length;) {
    const [mode, , blob, , status] = records[i++].split(' ');
    const oldPath = records[i++];
    const rename = status.startsWith('R');
    const copy = status.startsWith('C');
    const file = rename || copy ? records[i++] : oldPath;
    const regular = mode.startsWith(':100');
    if (regular && (status === 'D' || rename || status === 'T')) deletedOrMovedOldPaths.add(oldPath);
    // The original of a copy still exists. Its debt cannot transfer to a new file.
    originals.set(file, regular && !copy ? { oldPath, blob } : null);
  }
  for (const file of paths(git(target, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))) {
    if (!originals.has(file)) originals.set(file, null);
  }

  return {
    ref, commit, files: new Set(originals.keys()), deletedOrMovedOldPaths,
    isAddedPath(file) {
      return originals.has(file) && originals.get(file)?.oldPath !== file;
    },
    previousFile(file) {
      const original = originals.get(file);
      if (!original) return null;
      const { oldPath, blob } = original;
      const rule = sizeRule(oldPath);
      if (!rule) return null;
      const source = git(target, ['cat-file', 'blob', blob]);
      return { oldPath, rule, exemption: sizeExemption(oldPath, source), lines: countLines(source) };
    },
  };
}
