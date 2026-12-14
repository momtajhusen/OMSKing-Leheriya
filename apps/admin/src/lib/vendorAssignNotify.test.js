import test from 'node:test';
import assert from 'node:assert/strict';
import { vendorAssignNotifyToasts } from './vendorAssignNotify.js';

test('vendor assign toasts cover Gmail and WhatsApp outcomes', () => {
  const notes = [];
  const toast = Object.assign((msg) => notes.push(['info', msg]), {
    success: (msg) => notes.push(['success', msg]),
    error: (msg) => notes.push(['error', msg]),
  });
  vendorAssignNotifyToasts({
    email: 'sent',
    whatsapp: 'failed',
    telegram: '',
  }, toast);
  assert.deepEqual(notes.map((row) => row[0]), ['success', 'error']);
  assert.match(notes[1][1], /24h|Template/i);

  notes.length = 0;
  vendorAssignNotifyToasts({ emailReason: 'no_email', whatsappReason: 'no_phone' }, toast);
  assert.equal(notes.length, 2);
  assert.match(notes[0][1], /email/);
  assert.match(notes[1][1], /phone/);
});
