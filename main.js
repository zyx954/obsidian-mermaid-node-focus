'use strict';

const obsidian = require('obsidian');
const { Modal, Notice, MarkdownView, setIcon } = obsidian;

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const EXPORT_SCALE = 3;          // PNG export resolution multiplier
const MAX_CANVAS_SIDE = 16384;   // Chromium canvas side length limit
const MAX_CANVAS_AREA = 120e6;   // total pixel limit; the scale drops automatically above it
const FIT_PADDING = 24;

// ---------- Pure helpers (covered by test/helpers.test.js) ----------

function clampZoom(k) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

// Replace var(--x[, fallback]) with computed values. On export the SVG is rendered as a standalone
// image without the page's CSS variables; otherwise text falls back to the default font, grows wider
// and gets clipped by its foreignObject.
function resolveCssVars(text, lookup) {
  const re = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g;
  let out = text;
  for (let i = 0; i < 5; i++) {
    const next = out.replace(re, (m, name, fallback) => {
      const v = (lookup(name) || '').trim();
      if (v) return v;
      return fallback != null ? fallback.trim() : '';
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

function exportScale(w, h, wanted) {
  const k = Math.min(wanted, MAX_CANVAS_SIDE / w, MAX_CANVAS_SIDE / h, Math.sqrt(MAX_CANVAS_AREA / (w * h)));
  return Math.max(0.1, k);
}

function fitTransform(cw, ch, w, h, pad) {
  const k = clampZoom(Math.min((cw - 2 * pad) / w, (ch - 2 * pad) / h));
  return { k, x: (cw - w * k) / 2, y: (ch - h * k) / 2 };
}

// Zoom around the fixed point (px, py)
function zoomAt(t, px, py, factor) {
  const k = clampZoom(t.k * factor);
  const f = k / t.k;
  return { k, x: px - (px - t.x) * f, y: py - (py - t.y) * f };
}

function safeFileName(s) {
  const out = String(s || '').replace(/[\\/:*?"<>|#^[\]\n\r\t]/g, '_').trim();
  return out || 'mermaid';
}

// Edge data-id in Obsidian's built-in flowchart renderer is L_<from>_<to>_<index>. Node ids may contain
// underscores, so split at the point where both halves are known node ids.
function parseEdgeId(edgeId, ids) {
  const m = /^L_(.+)_\d+$/.exec(edgeId || '');
  if (!m) return null;
  const parts = m[1].split('_');
  for (let i = 1; i < parts.length; i++) {
    const from = parts.slice(0, i).join('_');
    const to = parts.slice(i).join('_');
    if (ids.has(from) && ids.has(to)) return { from, to };
  }
  return null;
}

// Edges directly connected to a node (split into outgoing and incoming) and the nodes they touch
function relatedTo(nodeId, edgeIds, ids) {
  const out = new Set();
  const into = new Set();
  const nodes = new Set([nodeId]);
  for (const edgeId of edgeIds) {
    const e = parseEdgeId(edgeId, ids);
    if (!e) continue;
    if (e.from === nodeId) { out.add(edgeId); nodes.add(e.to); }
    else if (e.to === nodeId) { into.add(edgeId); nodes.add(e.from); }
  }
  return { out, into, nodes };
}

// ---------- Click a node to highlight its edges ----------

const FOCUS_CLASSES = ['mfocus-on', 'mfocus-out', 'mfocus-in', 'mfocus-selected'];
const DRAG_SLOP = 4;             // pointer movement (px) above which a press counts as a drag, not a click

function clearFocus(svg) {
  svg.classList.remove('mfocus-focus');
  delete svg.dataset.mfocusSelected;
  svg.querySelectorAll('.' + FOCUS_CLASSES.join(', .')).forEach((el) => el.classList.remove(...FOCUS_CLASSES));
}

function focusNode(svg, nodeId) {
  clearFocus(svg);
  const all = (sel) => Array.from(svg.querySelectorAll(sel));
  const ids = new Set(all('g.pele-node[data-id], g.pele-cluster[data-id]').map((el) => el.dataset.id));
  const rel = relatedTo(nodeId, all('g.pele-edge[data-id]').map((el) => el.dataset.id), ids);
  svg.classList.add('mfocus-focus');
  svg.dataset.mfocusSelected = nodeId;
  all('g.pele-node[data-id]').forEach((el) => {
    if (rel.nodes.has(el.dataset.id)) el.classList.add('mfocus-on');
    if (el.dataset.id === nodeId) el.classList.add('mfocus-selected');
  });
  all('g.pele-edge[data-id], g.pele-edge-label[data-id]').forEach((el) => {
    if (rel.out.has(el.dataset.id)) el.classList.add('mfocus-on', 'mfocus-out');
    else if (rel.into.has(el.dataset.id)) el.classList.add('mfocus-on', 'mfocus-in');
  });
}

// A flowchart node that can be highlighted; linked nodes are left to Obsidian to open the link
function focusableNode(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const node = target.closest('g.pele-node[data-id]');
  if (!node || !node.closest('svg.pele-flowchart')) return null;
  if (node.classList.contains('internal-link') || target.closest('a')) return null;
  return node;
}

// Click a node to highlight it (click again to clear); click empty space in the diagram to clear.
// Returns whether the click was handled.
function handleDiagramClick(svg, target) {
  const node = focusableNode(target);
  if (node) {
    if (svg.dataset.mfocusSelected === node.dataset.id) clearFocus(svg);
    else focusNode(svg, node.dataset.id);
    return true;
  }
  if (svg.classList.contains('mfocus-focus')) {
    clearFocus(svg);
    return true;
  }
  return false;
}

// ---------- SVG and export ----------

// Obsidian 1.15's built-in diagram zoom changes the viewBox (visible area only) while the width/height
// attributes keep the full size. The viewer and export use the full diagram, not the current viewBox.
function intrinsicSize(attrW, attrH) {
  const num = (v) => (/^\s*\d+(\.\d+)?(px)?\s*$/.test(v || '') ? parseFloat(v) : 0);
  const w = num(attrW);
  const h = num(attrH);
  return w > 0 && h > 0 ? { w, h } : null;
}

// Clone the full diagram: reset the viewBox and drop inline sizing styles used for zooming
function cloneFullSvg(svg) {
  const full = intrinsicSize(svg.getAttribute('width'), svg.getAttribute('height'));
  const { w, h } = svgSize(svg);
  const clone = svg.cloneNode(true);
  if (full) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  ['width', 'height', 'max-width', 'margin-right', 'touch-action'].forEach((p) => clone.style.removeProperty(p));
  return { clone, w, h };
}

function svgSize(svg) {
  const full = intrinsicSize(svg.getAttribute('width'), svg.getAttribute('height'));
  if (full) return full;
  const vb = svg.viewBox && svg.viewBox.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { w: vb.width, h: vb.height };
  const r = svg.getBoundingClientRect();
  return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
}

function serializeSvg(svg) {
  const win = svg.ownerDocument.defaultView;
  const cs = win.getComputedStyle(svg);
  const lookup = (name) => cs.getPropertyValue(name);
  const { clone, w, h } = cloneFullSvg(svg);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.querySelectorAll('style').forEach((st) => {
    st.textContent = resolveCssVars(st.textContent, lookup);
  });
  [clone, ...clone.querySelectorAll('[style]')].forEach((el) => {
    const s = el.getAttribute('style');
    if (s && s.includes('var(')) el.setAttribute('style', resolveCssVars(s, lookup));
  });
  clone.style.fontFamily = cs.fontFamily;
  // Standalone rendering skips text-spacing-trim for CJK punctuation, so text is a few px wider than on
  // screen and the default foreignObject clipping would cut off the last character.
  clone.querySelectorAll('foreignObject').forEach((fo) => fo.setAttribute('overflow', 'visible'));
  return { xml: new win.XMLSerializer().serializeToString(clone), w, h };
}

function themeBackground(svg) {
  const doc = svg.ownerDocument;
  const v = doc.defaultView.getComputedStyle(doc.body).getPropertyValue('--background-primary').trim();
  return v || '#ffffff';
}

async function svgToPng(svg) {
  const { xml, w, h } = serializeSvg(svg);
  const doc = svg.ownerDocument;
  const img = new doc.defaultView.Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('Could not load SVG'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  });
  const k = exportScale(w, h, EXPORT_SCALE);
  const canvas = doc.createElement('canvas');
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  const g = canvas.getContext('2d');
  g.fillStyle = themeBackground(svg);
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode PNG'))), 'image/png');
  });
  return { blob, width: canvas.width, height: canvas.height, scale: k };
}

// Write a PNG blob with the web Clipboard API; fall back to Electron's clipboard if that fails
async function writePngToClipboard(blob, win, loadElectron) {
  try {
    await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': blob })]);
    return 'web';
  } catch (webErr) {
    try {
      const { clipboard, nativeImage } = loadElectron();
      clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())));
      return 'electron';
    } catch (electronErr) {
      console.error('[mermaid-node-focus] Clipboard API failed', webErr, 'Electron fallback failed', electronErr);
      throw new Error('The clipboard is not available');
    }
  }
}

async function copyPng(svg) {
  const { blob, width, height } = await svgToPng(svg);
  await writePngToClipboard(blob, svg.ownerDocument.defaultView, () => require('electron'));
  new Notice(`Copied PNG (${width}×${height})`);
}

async function saveFile(obsidianApp, data, defaultName, filter) {
  const electron = require('electron');
  const remote = electron.remote;
  if (remote && remote.dialog) {
    const path = require('path');
    const res = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
      defaultPath: path.join(remote.app.getPath('downloads'), defaultName),
      filters: [filter],
    });
    if (res.canceled || !res.filePath) return null;
    await require('fs').promises.writeFile(res.filePath, data);
    return res.filePath;
  }
  // Fallback without a system dialog: save into the current note's attachment folder
  const active = obsidianApp.workspace.getActiveFile();
  const target = await obsidianApp.fileManager.getAvailablePathForAttachment(defaultName, active ? active.path : '');
  await obsidianApp.vault.createBinary(target, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  return target;
}

async function savePng(obsidianApp, svg, baseName) {
  const { blob, width, height } = await svgToPng(svg);
  const buf = Buffer.from(await blob.arrayBuffer());
  const p = await saveFile(obsidianApp, buf, baseName + '.png', { name: 'PNG', extensions: ['png'] });
  if (p) new Notice(`Saved PNG (${width}×${height}): ${p}`);
}

async function saveSvg(obsidianApp, svg, baseName) {
  const { xml } = serializeSvg(svg);
  const data = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n' + xml, 'utf8');
  const p = await saveFile(obsidianApp, data, baseName + '.svg', { name: 'SVG', extensions: ['svg'] });
  if (p) new Notice('Saved SVG: ' + p);
}

function notifyError(action, err) {
  console.error('[mermaid-node-focus]', action, err);
  new Notice(`${action}: ${err && err.message ? err.message : err}`);
}

// ---------- Fullscreen viewer ----------

class MermaidViewerModal extends Modal {
  constructor(app, sourceSvg, baseName) {
    super(app);
    this.sourceSvg = sourceSvg;
    this.baseName = baseName;
    this.t = { k: 1, x: 0, y: 0 };
  }

  onOpen() {
    const { modalEl, contentEl } = this;
    modalEl.addClass('mfocus-modal');
    const bar = contentEl.createDiv({ cls: 'mfocus-bar' });
    this.stage = contentEl.createDiv({ cls: 'mfocus-stage' });
    this.canvasEl = this.stage.createDiv({ cls: 'mfocus-canvas' });

    const { clone, w, h } = cloneFullSvg(this.sourceSvg);
    this.w = w;
    this.h = h;
    this.canvasEl.appendChild(clone);

    const center = () => ({ x: this.stage.clientWidth / 2, y: this.stage.clientHeight / 2 });
    const btn = (icon, label, fn) => {
      const b = bar.createEl('button', { cls: 'clickable-icon mfocus-btn', attr: { 'aria-label': label } });
      setIcon(b, icon);
      b.addEventListener('click', fn);
      return b;
    };
    btn('zoom-out', 'Zoom out (-)', () => { const c = center(); this.apply(zoomAt(this.t, c.x, c.y, 1 / 1.25)); });
    this.label = bar.createSpan({ cls: 'mfocus-zoom-label' });
    btn('zoom-in', 'Zoom in (+)', () => { const c = center(); this.apply(zoomAt(this.t, c.x, c.y, 1.25)); });
    btn('scan', 'Fit to window (0 or double-click)', () => this.fit());
    btn('square', 'Actual size, 100% (1)', () => this.actual());
    bar.createDiv({ cls: 'mfocus-sep' });
    btn('copy', 'Copy PNG', () => copyPng(this.sourceSvg).catch((e) => notifyError('Could not copy PNG', e)));
    btn('image-down', 'Save PNG…', () => savePng(this.app, this.sourceSvg, this.baseName).catch((e) => notifyError('Could not save PNG', e)));
    btn('file-code', 'Save SVG…', () => saveSvg(this.app, this.sourceSvg, this.baseName).catch((e) => notifyError('Could not save SVG', e)));
    bar.createDiv({ cls: 'mfocus-sep' });
    btn('fullscreen', 'Toggle system fullscreen (F)', () => this.toggleFullscreen());
    bar.createSpan({ cls: 'mfocus-hint', text: 'Click a node to highlight its links · Scroll to zoom · Drag to pan · Double-click to fit · Esc or Cmd/Ctrl+W to close' });

    this.stage.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.stage.addEventListener('dblclick', () => this.fit());

    const key = (k, fn) => this.scope.register([], k, (e) => { e.preventDefault(); fn(); return false; });
    key('=', () => { const c = center(); this.apply(zoomAt(this.t, c.x, c.y, 1.25)); });
    key('+', () => { const c = center(); this.apply(zoomAt(this.t, c.x, c.y, 1.25)); });
    key('-', () => { const c = center(); this.apply(zoomAt(this.t, c.x, c.y, 1 / 1.25)); });
    key('0', () => this.fit());
    key('1', () => this.actual());
    key('f', () => this.toggleFullscreen());
    // Cmd/Ctrl+W closes the viewer; without this the key reaches the app scope and closes the note tab behind it
    this.scope.register(['Mod'], 'w', (e) => { e.preventDefault(); this.close(); return false; });
    // Fallback: catch Esc (key, code or keyCode) in the window capture phase instead of relying on the
    // Obsidian keymap, where Esc occasionally did not close the viewer. Only the topmost modal reacts,
    // and in system fullscreen the browser exits fullscreen first.
    this.onKeyCapture = (e) => {
      if (!(e.key === 'Escape' || e.code === 'Escape' || e.keyCode === 27)) return;
      const doc = this.modalEl.ownerDocument;
      if (doc.fullscreenElement) return;
      const all = doc.querySelectorAll('.modal-container');
      if (all[all.length - 1] !== this.containerEl) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
    modalEl.win.addEventListener('keydown', this.onKeyCapture, true);

    this.onFsChange = () => this.fit();
    modalEl.ownerDocument.addEventListener('fullscreenchange', this.onFsChange);
    modalEl.tabIndex = -1;
    modalEl.win.requestAnimationFrame(() => { this.fit(); modalEl.focus(); });
  }

  apply(t) {
    this.t = t;
    this.canvasEl.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
    this.label.setText(Math.round(t.k * 100) + '%');
  }

  fit() {
    this.apply(fitTransform(this.stage.clientWidth, this.stage.clientHeight, this.w, this.h, FIT_PADDING));
  }

  actual() {
    const c = { x: this.stage.clientWidth / 2, y: this.stage.clientHeight / 2 };
    this.apply(zoomAt(this.t, c.x, c.y, 1 / this.t.k));
  }

  onWheel(e) {
    e.preventDefault();
    // Horizontal trackpad swipe pans; everything else (mouse wheel, pinch with ctrlKey) zooms around the pointer
    if (!e.ctrlKey && e.deltaMode === 0 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.apply({ k: this.t.k, x: this.t.x - e.deltaX, y: this.t.y - e.deltaY });
      return;
    }
    const r = this.stage.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    this.apply(zoomAt(this.t, e.clientX - r.left, e.clientY - r.top, factor));
  }

  onPointerDown(e) {
    if (e.button !== 0) return;
    const stage = this.stage;
    const downTarget = e.target;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { ...this.t };
    stage.setPointerCapture(e.pointerId);
    stage.addClass('is-panning');
    const move = (ev) => this.apply({ k: start.k, x: start.x + ev.clientX - sx, y: start.y + ev.clientY - sy });
    const up = (ev) => {
      // Pointer capture retargets the click event to the stage, so a click is detected here as "barely moved"
      if (ev.type === 'pointerup' && Math.hypot(ev.clientX - sx, ev.clientY - sy) <= DRAG_SLOP) {
        const svg = this.canvasEl.querySelector(':scope > svg');
        if (svg) handleDiagramClick(svg, downTarget);
      }
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', up);
      stage.removeClass('is-panning');
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  }

  toggleFullscreen() {
    const doc = this.modalEl.ownerDocument;
    if (doc.fullscreenElement) doc.exitFullscreen();
    else this.modalEl.requestFullscreen().catch((e) => notifyError('Could not enter system fullscreen', e));
  }

  onClose() {
    const doc = this.modalEl.ownerDocument;
    doc.removeEventListener('fullscreenchange', this.onFsChange);
    this.modalEl.win.removeEventListener('keydown', this.onKeyCapture, true);
    if (doc.fullscreenElement) doc.exitFullscreen();
    this.contentEl.empty();
  }
}

// ---------- Plugin ----------

module.exports = class MermaidNodeFocusPlugin extends obsidian.Plugin {
  onload() {
    this.lastHost = null;
    const onHover = (e) => this.onHover(e);
    const listen = (doc) => {
      this.registerDomEvent(doc, 'mouseover', onHover);
      // Capture phase: run before Live Preview treats the click as "edit the code block"
      this.registerDomEvent(doc, 'mousedown', (e) => this.onDiagramMouseDown(e), true);
      this.registerDomEvent(doc, 'click', (e) => this.onDiagramClick(e), true);
      this.registerDomEvent(doc, 'keydown', (e) => {
        if (e.key === 'Escape' && !doc.querySelector('.modal-container')) {
          doc.querySelectorAll('svg.mfocus-focus').forEach(clearFocus);
        }
      }, true);
    };
    listen(activeDocument);
    this.registerEvent(this.app.workspace.on('window-open', (win) => listen(win.doc)));

    this.addCommand({
      id: 'open-viewer',
      name: 'Open diagram in viewer (last hovered, or first in note)',
      checkCallback: (checking) => this.runOnTarget(checking, (svg, name) => this.openViewer(svg, name)),
    });
    this.addCommand({
      id: 'copy-png',
      name: 'Copy diagram as PNG',
      checkCallback: (checking) => this.runOnTarget(checking, (svg) => copyPng(svg).catch((e) => notifyError('Could not copy PNG', e))),
    });
    this.addCommand({
      id: 'save-png',
      name: 'Save diagram as PNG…',
      checkCallback: (checking) => this.runOnTarget(checking, (svg, name) => savePng(this.app, svg, name).catch((e) => notifyError('Could not save PNG', e))),
    });
  }

  // A flowchart inside a note (the fullscreen viewer handles its own clicks)
  inlineDiagram(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const svg = target.closest('svg.pele-flowchart');
    if (!svg || svg.closest('.mfocus-modal') || !svg.closest('.mermaid')) return null;
    return svg;
  }

  onDiagramMouseDown(e) {
    this.downAt = { x: e.clientX, y: e.clientY };
    const svg = this.inlineDiagram(e.target);
    if (!svg || e.button !== 0) return;
    if (focusableNode(e.target) || svg.classList.contains('mfocus-focus')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onDiagramClick(e) {
    const svg = this.inlineDiagram(e.target);
    if (!svg || e.button !== 0) return;
    const d = this.downAt;
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_SLOP) return;
    if (handleDiagramClick(svg, e.target)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onunload() {
    activeDocument.querySelectorAll('svg.mfocus-focus').forEach(clearFocus);
    activeDocument.querySelectorAll('.mfocus-toolbar').forEach((el) => el.remove());
    activeDocument.querySelectorAll('.mfocus-anchor').forEach((el) => el.removeClass('mfocus-anchor'));
  }

  // Event delegation: inject the toolbar only when the pointer enters a .mermaid block; no DOM observers, no full scans
  onHover(e) {
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    const host = t.closest('.mermaid');
    if (!host || host.closest('.mfocus-modal')) return;
    const svg = host.querySelector(':scope > svg');
    if (!svg) return;
    this.lastHost = host;
    const anchor = host.parentElement;
    if (!anchor || anchor.querySelector(':scope > .mfocus-toolbar')) return;
    this.injectToolbar(host, anchor);
  }

  // The toolbar is attached to the parent of .mermaid: wide diagrams scroll .mermaid horizontally
  // (overflow-x: auto), so a toolbar inside it would scroll away with the content.
  injectToolbar(host, anchor) {
    anchor.addClass('mfocus-anchor');
    const bar = anchor.createDiv({ cls: 'mfocus-toolbar' });
    // Stop Live Preview from treating the click as "edit the code block"
    bar.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    const btn = (icon, label, fn) => {
      const b = bar.createEl('button', { cls: 'clickable-icon mfocus-btn', attr: { 'aria-label': label } });
      setIcon(b, icon);
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cur = anchor.querySelector(':scope > .mermaid') || host;
        const svg = cur.querySelector(':scope > svg');
        if (svg) fn(svg, this.baseNameFor(cur));
      });
    };
    btn('maximize-2', 'Open in viewer (zoom and pan)', (svg, name) => this.openViewer(svg, name));
    btn('copy', 'Copy PNG', (svg) => copyPng(svg).catch((e) => notifyError('Could not copy PNG', e)));
    btn('image-down', 'Save PNG…', (svg, name) => savePng(this.app, svg, name).catch((e) => notifyError('Could not save PNG', e)));
  }

  openViewer(svg, baseName) {
    new MermaidViewerModal(this.app, svg, baseName).open();
  }

  findTarget() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return null;
    const root = view.containerEl;
    if (this.lastHost && this.lastHost.isConnected && root.contains(this.lastHost)) {
      const svg = this.lastHost.querySelector(':scope > svg');
      if (svg) return { host: this.lastHost, svg };
    }
    const svg = root.querySelector('.mermaid > svg');
    return svg ? { host: svg.parentElement, svg } : null;
  }

  runOnTarget(checking, fn) {
    const target = this.findTarget();
    if (!target) return false;
    if (!checking) fn(target.svg, this.baseNameFor(target.host));
    return true;
  }

  // "<note name>-mermaid-<index>", where the index follows DOM order within the view
  baseNameFor(host) {
    let file = null;
    let root = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!root && leaf.view instanceof MarkdownView && leaf.view.containerEl.contains(host)) {
        root = leaf.view.containerEl;
        file = leaf.view.file;
      }
    });
    const idx = root ? Array.from(root.querySelectorAll('.mermaid')).indexOf(host) + 1 : 1;
    return safeFileName((file ? file.basename : 'mermaid') + '-mermaid-' + Math.max(1, idx));
  }
};

module.exports.helpers = { parseEdgeId, relatedTo, intrinsicSize, clampZoom, resolveCssVars, exportScale, fitTransform, zoomAt, safeFileName, writePngToClipboard };
