import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { toast } from 'react-hot-toast';

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, files = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, files);
    else if (/\.(js|jsx)$/.test(name) && !name.endsWith('.test.js')) files.push(full);
  }
  return files;
}

test('react-hot-toast has no info method, and the Myntra packing notice uses a method that exists', () => {
  assert.equal(typeof toast, 'function');
  assert.equal(typeof toast.success, 'function');
  assert.equal(typeof toast.error, 'function');
  assert.equal(toast.info, undefined);

  const pages = [
    'pages/admin/OrderDetailPage.jsx',
    'pages/admin/OrdersPage.jsx',
    'pages/admin/ShippingPage.jsx',
  ];
  for (const rel of pages) {
    const src = fs.readFileSync(path.join(srcRoot, rel), 'utf8');
    assert.doesNotMatch(src, /toast\.info\(/, `${rel} calls toast.info, which throws before Myntra ready-to-dispatch`);
    assert.match(src, /toast\('Myntra se packet ban raha hai — naya tab band mat karo'\)/);
  }
});

test('every toast method the admin calls exists on react-hot-toast', () => {
  const allowed = new Set(['success', 'error', 'loading', 'custom', 'dismiss', 'remove', 'promise']);
  const missing = [];
  for (const file of walk(srcRoot)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const match of src.matchAll(/\btoast\.([A-Za-z]+)\(/g)) {
      if (!allowed.has(match[1]) || typeof toast[match[1]] !== 'function') {
        missing.push(`${path.relative(srcRoot, file)} toast.${match[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('toast helper info does not call a missing react-hot-toast method', () => {
  const helper = fs.readFileSync(path.join(srcRoot, 'components/ui/Toast.jsx'), 'utf8');
  assert.match(helper, /info:\s*\(message\)\s*=>/);
  assert.doesNotMatch(helper, /toast\.info\(/);
});
