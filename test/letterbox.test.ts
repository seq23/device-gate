// An iPhone-only app on an iPad: iOS draws its window bigger and centred, AXe reads it in the app's own points.
// The tree is the one ApprovalPrep's gate read on an iPad Air 11-inch (run 53161123688): a 375x667 app on an 820x1180
// screen, its button at 188,247 drawn at 410,436.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { elements, onScreen, region, Ui, type AxNode } from '../src/ui';
import { Sim } from '../src/sim';

const AIR = { w: 820, h: 1180 };
const app = (w: number, h: number): AxNode => ({ type: 'Application', AXLabel: 'ApprovalPrep', frame: { x: 0, y: 0, width: w, height: h }, children: [
  { type: 'ScrollArea', frame: { x: 0, y: 0, width: w, height: h - 60 } },
  { type: 'Button', AXLabel: 'Unlock my kit', frame: { x: 16, y: 223, width: 343, height: 48 } },
  { type: 'Button', AXLabel: 'Home, current tab', frame: { x: 0, y: h - 50, width: 90, height: 50 } },
] });

test('an iPhone app on an iPad is read where it is drawn', () => {
  const els = onScreen(elements(app(375, 667)), AIR);
  const b = els.find(e => e.text === 'Unlock my kit')!.box;
  assert.deepEqual([Math.round((b.x1 + b.x2) / 2), Math.round((b.y1 + b.y2) / 2)], [410, 437]);
  assert.deepEqual(els[0]!.box, { x1: 0, y1: 0, x2: 820, y2: 1180 }, 'screenshot positions are read against the whole screen');
  assert.deepEqual(els[0]!.window, { x1: 78, y1: 0, x2: 742, y2: 1180 });
});

test('margin taps and drags stay inside the app window, not the black beside it', () => {
  const view = region(onScreen(elements(app(375, 667)), AIR), { tabs: ['Home'] });
  assert.equal(view.x1, 78);
  assert.equal(view.x2, 742);
  assert.ok(view.y2 < 1092, 'and above the tab bar');
});

test('an app that fills the screen is left as it is', () => {
  for (const [w, h] of [[402, 874], [820, 1180]] as const) {
    const els = elements(app(w, h));
    assert.deepEqual(onScreen(els, { w, h }), els);
  }
});

/** A Simulator whose xcrun and axe are these two scripts. */
function fake(getenv: string): { ui: Ui; taps: () => string; undo: () => void } {
  const bin = mkdtempSync(join(tmpdir(), 'ipad-')), was = process.env.PATH, asked = join(bin, 'taps');
  writeFileSync(join(bin, 'tree.json'), JSON.stringify([app(375, 667)]));
  writeFileSync(join(bin, 'axe'), `#!/bin/sh\nif [ "$1" = describe-ui ]; then cat '${join(bin, 'tree.json')}'; else echo "$@" >> '${asked}'; fi\n`);
  writeFileSync(join(bin, 'xcrun'), `#!/bin/sh\n${getenv}\n`);
  chmodSync(join(bin, 'axe'), 0o755); chmodSync(join(bin, 'xcrun'), 0o755);
  process.env.PATH = `${bin}${delimiter}${was}`;
  const ui = new Ui(new Sim('test', { bundleId: 'com.example.app', process: 'Example' }), join(bin, 'work'), () => {});
  return { ui, taps: () => readFileSync(asked, 'utf8'), undo: () => { process.env.PATH = was; } };
}

test('a tap on a button of an iPhone app on an iPad goes to the screen position', () => {
  const f = fake('case "$4" in *WIDTH) echo 1640;; *HEIGHT) echo 2360;; *SCALE) echo 2.000000;; esac');
  try {
    f.ui.tap('Unlock my kit');
    assert.match(f.taps(), /^tap -x 410 -y 437 --udid test$/m);
  } finally { f.undo(); }
});

test('no screen size is a check not run, never a tap at a guessed place', () => {
  const f = fake('exit 0');
  try { assert.throws(() => f.ui.tap('Unlock my kit'), /gave no screen size/); } finally { f.undo(); }
});
