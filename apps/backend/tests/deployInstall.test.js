const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('live backend deploy installs packages without a prompt and refuses to restart if pdf-lib is missing', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../../.github/workflows/deploy-backend.yml'), 'utf8');
  assert.match(workflow, /CI=true pnpm install --frozen-lockfile/);
  assert.match(workflow, /cd apps\/backend && node -e "require\('pdf-lib'\)"/);
  assert.match(workflow, /pdf-lib is not installed/);
});
