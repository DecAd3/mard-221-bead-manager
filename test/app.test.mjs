import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM, VirtualConsole } from 'jsdom';

const root = new URL('../', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
const sources = await Promise.all(['lucide.min.js', 'palette.js', 'app.js'].map(file =>
  readFile(new URL(file, root), 'utf8')));
const key = 'mard-bead-manager-v1';

async function app(t, saved) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(html, {
    url: 'http://localhost:5173/', runScripts: 'outside-only', virtualConsole: console,
  });
  const w = dom.window;
  w.scrollTo = () => {};
  if (saved) w.localStorage.setItem(key, saved);
  // Let jsdom finish its own DOMContentLoaded before loading the app scripts.
  await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  sources.forEach(source => w.eval(source));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  t.after(() => { w.close(); assert.deepEqual(errors, [], 'no runtime errors'); });
  const $ = selector => {
    const element = w.document.querySelector(selector);
    assert.ok(element, `element exists: ${selector}`);
    return element;
  };
  return {
    w, $, click: selector => $(selector).click(),
    input(selector, value, event = 'input') {
      $(selector).value = value;
      $(selector).dispatchEvent(new w.Event(event, { bubbles: true }));
    },
    saved: () => JSON.parse(w.localStorage.getItem(key)),
    inventory: code => w.getInventory().get(code),
  };
}

test('all six sections navigate and 221 colors render without runtime errors', async t => {
  const a = await app(t);
  assert.equal(a.w.MARD_COLORS.length, 221);
  assert.equal(new Set(a.w.MARD_COLORS.map(c => c.code)).size, 221);
  assert.equal(Object.keys(a.saved().opening).length, 221);
  assert.ok(Object.values(a.saved().opening).every(quantity => quantity === 1000));
  for (const view of ['guide', 'warehouse', 'calculator', 'dashboard', 'restock', 'palette']) {
    a.click(`[data-view="${view}"]`);
    assert.ok(a.$(`#view-${view}`).classList.contains('active'));
    assert.equal(a.w.document.querySelectorAll('.view.active').length, 1);
  }
  assert.equal(a.w.document.querySelectorAll('#palette-grid [data-pick-color]').length, 221);
  a.click('#home-btn');
  assert.ok(a.$('#view-welcome').classList.contains('active'));
});

test('opening stock → usage → restock → deletion → reload keeps inventory consistent', async t => {
  const a = await app(t);
  a.input('[data-opening-code="A1"]', '100', 'change');
  a.click('#palette-grid [data-pick-color="A1"]');
  a.input('#calc-project', '小猫挂件');
  a.input('#calc-quantity', '80');
  assert.match(a.$('#preview-after').textContent, /20/);
  a.click('#confirm-record');
  assert.equal(a.inventory('A1').current, 20);
  assert.equal(a.saved().ledger[0].project, '小猫挂件');
  a.click('[data-view="restock"]');
  a.click('[data-restock-code="A1"]');
  a.input('#calc-quantity', '100');
  a.click('#confirm-record');
  assert.equal(a.inventory('A1').current, 120);
  const addition = a.saved().ledger.find(r => r.type === 'add');
  a.click(`[data-delete-record="${addition.id}"]`);
  assert.equal(a.inventory('A1').current, 20);
  const reloaded = await app(t, a.w.localStorage.getItem(key));
  assert.equal(reloaded.inventory('A1').current, 20);
  assert.equal(reloaded.saved().ledger.length, 1);
});

test('bulk opening parses default quantity, delimiters and skips unknown codes', async t => {
  const a = await app(t);
  a.click('#opening-import-btn');
  a.input('#opening-text', 'A1\nA2 1200\nB5,300\nZZ999 100');
  assert.match(a.$('#opening-summary').textContent, /可导入 3 条.*无法识别 1 条/);
  a.click('#confirm-opening-import');
  assert.equal(a.inventory('A1').current, 500);
  assert.equal(a.inventory('A2').current, 1200);
  assert.equal(a.inventory('B5').current, 300);
});

test('threshold updates restock list and search filters color cards', async t => {
  const a = await app(t);
  a.input('[data-opening-code="A1"]', '80', 'change');
  a.click('#warning-settings-btn');
  a.input('#warning-value-input', '100');
  a.click('#confirm-warning-value');
  assert.equal(a.inventory('A1').status, '偏低');
  assert.equal(a.$('[data-restock-code="A1"]').dataset.restockQty, '20');
  a.input('#palette-search', 'A1');
  const cards = [...a.w.document.querySelectorAll('#palette-grid [data-pick-color]')];
  assert.ok(cards.length > 0 && cards.length < 221);
  assert.ok(cards.every(card => {
    const color = a.w.MARD_COLORS.find(color => color.code === card.dataset.pickColor);
    return `${color.code} ${color.hex}`.toUpperCase().includes('A1');
  }));
});

test('backup round-trip restores data and invalid JSON preserves current state', async t => {
  const a = await app(t);
  a.input('[data-opening-code="A1"]', '400', 'change');
  let exported;
  a.w.Blob = class { constructor(parts) { exported = parts.join(''); } };
  a.w.URL.createObjectURL = () => 'blob:test';
  a.w.URL.revokeObjectURL = () => {};
  a.w.HTMLAnchorElement.prototype.click = () => {};
  a.click('#export-btn');
  assert.equal(JSON.parse(exported).opening.A1, 400);
  const b = await app(t);
  await b.w.importData({ text: async () => exported });
  assert.equal(b.inventory('A1').current, 400);
  await b.w.importData({ text: async () => '{broken' });
  assert.equal(b.inventory('A1').current, 400);
  assert.match(b.$('#toast').textContent, /导入失败/);
});

test('calculator rejects missing color and zero quantity; reset respects cancellation', async t => {
  const a = await app(t);
  a.click('#confirm-record');
  assert.equal(a.saved().ledger.length, 0);
  a.click('#palette-grid [data-pick-color="A1"]');
  a.input('#calc-quantity', '0');
  a.click('#confirm-record');
  assert.equal(a.saved().ledger.length, 0);
  a.input('[data-opening-code="A1"]', '500', 'change');
  a.w.confirm = () => false;
  a.click('#reset-btn');
  assert.equal(a.inventory('A1').current, 500);
  a.w.confirm = () => true;
  a.click('#reset-btn');
  assert.equal(a.inventory('A1').current, 1000);
});

test('default migration preserves existing opening values, zero stock and ledger', async t => {
  const saved = JSON.stringify({ opening: { A1: 250, A2: 0 }, ledger: [
    { id: 'existing', code: 'A1', type: 'use', quantity: 50, date: '2026-10-09', createdAt: '2026-10-09' },
  ], warningValue: 30 });
  const a = await app(t, saved);
  assert.equal(a.inventory('A1').current, 200);
  assert.equal(a.inventory('A2').current, 0);
  assert.equal(a.inventory('B1').current, 1000);
  assert.equal(a.saved().ledger.length, 1);
  const reloaded = await app(t, a.w.localStorage.getItem(key));
  assert.equal(reloaded.inventory('A1').current, 200);
  assert.equal(reloaded.inventory('A2').current, 0);
});
