import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runBackup } from '../scripts/backup.js';

test('backup copies the database and prunes old files', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'hypiak-backup-'));
  try {
    const dbPath = path.join(tmp, 'src.db');
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('hello');");
    db.close();

    const dir = path.join(tmp, 'backups');
    for (let i = 0; i < 4; i++) {
      await runBackup({ dbPath, dir, keep: 3, now: new Date(2026, 0, 1 + i, 3, 0) });
    }
    const files = readdirSync(dir).sort();
    assert.equal(files.length, 3);
    assert.equal(files[0], 'hypiak-2026-01-02-0300.db');

    const copy = new DatabaseSync(path.join(dir, files[2]));
    assert.equal(copy.prepare('SELECT v FROM t').get().v, 'hello');
    copy.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
