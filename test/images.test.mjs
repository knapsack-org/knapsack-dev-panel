import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { benchmarkContext } from '../src/images.mjs';

test('working-copy context: tracked, edited and new files; no ignored or deleted ones', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kdp-'));
  const repo = join(root, 'bench');
  mkdirSync(join(repo, 'src', 'old', '__pycache__'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(repo, '.gitignore'), '__pycache__/\n');
  writeFileSync(join(repo, 'src', 'a.py'), 'committed');
  writeFileSync(join(repo, 'src', 'gone.py'), 'x');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  writeFileSync(join(repo, 'src', 'a.py'), 'edited');
  writeFileSync(join(repo, 'src', 'new.py'), 'new');
  writeFileSync(join(repo, 'src', 'old', '__pycache__', 'x.pyc'), 'junk');
  rmSync(join(repo, 'src', 'gone.py'));
  try {
    const cfg = { dataDir: join(root, 'data'), repos: { python: repo } };
    const { dir, label } = await benchmarkContext(cfg, 'python', 'local', () => {});
    assert.equal(label, 'local');
    assert.equal(readFileSync(join(dir, 'src', 'a.py'), 'utf8'), 'edited');
    assert.equal(readFileSync(join(dir, 'src', 'new.py'), 'utf8'), 'new');
    assert.equal(existsSync(join(dir, 'src', 'gone.py')), false);
    assert.equal(existsSync(join(dir, 'src', 'old')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
