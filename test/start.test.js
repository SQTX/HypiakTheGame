import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = path.resolve('server/index.js');

async function freePort() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

// PM2 nie uruchamia skryptu bezpośrednio: jego plik pośredni robi import(), więc process.argv[1] to nie server/index.js.
for (const [name, args] of [
  ['bezpośrednio (npm start)', [entry]],
  ['przez import(), jak PM2', ['-e', `import(${JSON.stringify(pathToFileURL(entry).href)})`]],
]) {
  test(`serwer startuje ${name}`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-start-'));
    const port = await freePort();
    const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', ...args], {
      cwd: dir, // bez .env projektu
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: path.join(dir, 't.db') },
      stdio: 'ignore',
    });
    try {
      let status = 0;
      for (let i = 0; i < 50 && status !== 200; i++) {
        await new Promise((r) => setTimeout(r, 100));
        status = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status, () => 0);
      }
      assert.equal(status, 200);
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await once(child, 'exit');
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
