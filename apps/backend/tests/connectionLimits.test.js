const test = require('node:test');
const assert = require('node:assert');

const { MONGOOSE_OPTIONS, redactMongoUri } = require('../src/db/connect');
const { WORKER_OPTIONS } = require('../src/services/bullTransport');

test('mongoose pool is capped so the backend cannot open ~100 connections to mongod', () => {
  assert.strictEqual(MONGOOSE_OPTIONS.maxPoolSize, 15);
  assert.strictEqual(MONGOOSE_OPTIONS.minPoolSize, 2);
  assert.strictEqual(MONGOOSE_OPTIONS.maxIdleTimeMS, 30000);
  assert.strictEqual(MONGOOSE_OPTIONS.serverSelectionTimeoutMS, 5000);
  assert.strictEqual(MONGOOSE_OPTIONS.socketTimeoutMS, 45000);
});

test('bull worker keeps locks long enough on a slow CPU', () => {
  assert.strictEqual(WORKER_OPTIONS.concurrency, 2);
  assert.strictEqual(WORKER_OPTIONS.lockDuration, 60000);
  assert.strictEqual(WORKER_OPTIONS.stalledInterval, 30000);
});

test('connection log never contains mongo credentials', () => {
  const out = redactMongoUri('mongodb://user:s3cret%21@127.0.0.1:27017/omsking?authSource=admin');
  assert.ok(!out.includes('s3cret'));
  assert.ok(!out.includes('user:'));
  assert.ok(out.includes('127.0.0.1:27017/omsking'));
});
