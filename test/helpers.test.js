const Module = require('module');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'obsidian') {
    return { Plugin: class {}, Modal: class {}, Notice: class {}, MarkdownView: class {}, setIcon() {} };
  }
  return origLoad.apply(this, arguments);
};
const { helpers } = require('../main.js');
Module._load = origLoad;

const { resolveCssVars, exportScale, fitTransform, zoomAt, safeFileName, clampZoom } = helpers;

test('resolveCssVars replaces variables, uses fallbacks and handles nesting', () => {
  const vars = { '--font-mermaid': '"PingFang SC", sans-serif', '--a': 'var(--b)', '--b': 'red' };
  const lookup = (n) => vars[n] || '';
  assert.equal(resolveCssVars('font-family:var(--font-mermaid);', lookup), 'font-family:"PingFang SC", sans-serif;');
  assert.equal(resolveCssVars('color:var(--missing, blue)', lookup), 'color:blue');
  assert.equal(resolveCssVars('color:var(--missing, rgb(1, 2, 3))', lookup), 'color:rgb(1, 2, 3)');
  assert.equal(resolveCssVars('color:var(--a)', lookup), 'color:red');
  assert.equal(resolveCssVars('color:var(--missing)', lookup), 'color:');
  assert.equal(resolveCssVars('no vars here', lookup), 'no vars here');
});

test('exportScale respects side length and total area limits', () => {
  assert.equal(exportScale(1000, 500, 3), 3);
  assert.ok(exportScale(10000, 100, 3) * 10000 <= 16384);
  const k = exportScale(8000, 8000, 3);
  assert.ok(8000 * k * 8000 * k <= 120e6 + 1);
});

test('fitTransform centers with padding', () => {
  const t = fitTransform(1000, 500, 200, 100, 0);
  assert.equal(t.k, 5);
  assert.equal(t.x, 0);
  assert.equal(t.y, 0);
  const t2 = fitTransform(1000, 1000, 100, 100, 50);
  assert.equal(t2.k, 9);
  assert.equal(t2.x, 50);
});

test('zoomAt keeps the point under the pointer fixed', () => {
  const t = { k: 1, x: 10, y: 20 };
  const px = 110;
  const py = 70;
  const before = { x: (px - t.x) / t.k, y: (py - t.y) / t.k };
  const n = zoomAt(t, px, py, 2);
  assert.equal(n.k, 2);
  assert.equal((px - n.x) / n.k, before.x);
  assert.equal((py - n.y) / n.k, before.y);
  assert.equal(zoomAt({ k: 19, x: 0, y: 0 }, 0, 0, 10).k, 20);
  assert.equal(clampZoom(0), 0.05);
});

test('safeFileName removes invalid characters', () => {
  assert.equal(safeFileName('a/b:c?d#e'), 'a_b_c_d_e');
  assert.equal(safeFileName('  '), 'mermaid');
});

test('intrinsicSize accepts numeric sizes only', () => {
  assert.deepStrictEqual(helpers.intrinsicSize('6344', '1330'), { w: 6344, h: 1330 });
  assert.deepStrictEqual(helpers.intrinsicSize('120.5px', '80'), { w: 120.5, h: 80 });
  assert.strictEqual(helpers.intrinsicSize('100%', '80'), null);
  assert.strictEqual(helpers.intrinsicSize(null, '80'), null);
});

test('parseEdgeId splits at known node ids, including ids with underscores', () => {
  const ids = new Set(['U', 'WN', 'IN2', 'my_node', 'b']);
  assert.deepEqual(helpers.parseEdgeId('L_U_WN_0', ids), { from: 'U', to: 'WN' });
  assert.deepEqual(helpers.parseEdgeId('L_my_node_IN2_1', ids), { from: 'my_node', to: 'IN2' });
  assert.equal(helpers.parseEdgeId('i1', ids), null);
  assert.equal(helpers.parseEdgeId('L_U_X_0', ids), null);
});

test('relatedTo separates outgoing edges, incoming edges and neighbor nodes', () => {
  const ids = new Set(['A', 'B', 'C', 'D']);
  const r = helpers.relatedTo('B', ['L_A_B_0', 'L_B_C_0', 'L_C_D_0'], ids);
  assert.deepEqual([...r.out], ['L_B_C_0']);
  assert.deepEqual([...r.into], ['L_A_B_0']);
  assert.deepEqual([...r.nodes].sort(), ['A', 'B', 'C']);
});

test('writePngToClipboard uses the Clipboard API and falls back to Electron', async () => {
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  class ClipboardItem { constructor(items) { this.items = items; } }
  const written = [];
  const win = { ClipboardItem, navigator: { clipboard: { write: async (items) => { written.push(...items); } } } };
  const noElectron = () => { throw new Error('electron must not be loaded'); };
  assert.equal(await helpers.writePngToClipboard(blob, win, noElectron), 'web');
  assert.equal(written.length, 1);
  assert.equal(written[0].items['image/png'], blob);

  const denied = { ClipboardItem, navigator: { clipboard: { write: async () => { throw new Error('denied'); } } } };
  const images = [];
  const electron = () => ({
    nativeImage: { createFromBuffer: (buf) => ({ buf }) },
    clipboard: { writeImage: (img) => images.push(img) },
  });
  assert.equal(await helpers.writePngToClipboard(blob, denied, electron), 'electron');
  assert.deepEqual([...images[0].buf], [137, 80, 78, 71]);

  const origError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(helpers.writePngToClipboard(blob, { navigator: {} }, noElectron), /clipboard is not available/);
  } finally {
    console.error = origError;
  }
});
