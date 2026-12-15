import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const lib = fs.readFileSync(new URL('./orderPrint.js', import.meta.url), 'utf8');

test('openPrintHtml opens about:blank without noopener so Chrome keeps the window handle', () => {
  assert.match(lib, /window\.open\('about:blank', '_blank'\)/);
  assert.doesNotMatch(lib, /noopener,noreferrer/);
});
