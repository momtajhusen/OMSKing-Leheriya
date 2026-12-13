const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('boot drains stale BullMQ jobs and listens before starting the worker', () => {
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  assert.match(server, /Listen before BullMQ/);
  assert.match(server, /app\.listen[\s\S]*await startJobWorker\(\)/);
  const listenAt = server.indexOf('app.listen');
  const workerAt = server.indexOf('await startJobWorker()');
  assert.ok(listenAt >= 0 && workerAt > listenAt);

  const bull = fs.readFileSync(path.join(__dirname, '../src/services/bullTransport.js'), 'utf8');
  assert.match(bull, /obliterate\(\{\s*force:\s*true\s*\}\)/);
  assert.match(bull, /autorun:\s*false/);
  assert.match(bull, /resumeBullWorker/);

  const jobs = fs.readFileSync(path.join(__dirname, '../src/services/jobQueue.service.js'), 'utf8');
  assert.match(jobs, /resumeBullWorker/);
  assert.match(jobs, /setTimeout\(\(\)\s*=>\s*\{[\s\S]*recoverStuck/);
});
