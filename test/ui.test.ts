// The screen reader's pure logic on Linux: where a tap may land, how words match, and the app's layout words.
// Ported from approvalprep apps/mobile/tests/deviceGate.test.ts @ bf376501, with ApprovalPrep's tab bar passed in as
// a Layout instead of built in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { clear, elements, find, isTab, keyboard, matches, region, Ui, type AxNode, type Layout } from '../src/ui';
import { appIds, type Sim } from '../src/sim';
import { ocrLines } from '../src/steps';

const AP: Layout = { tabs: ['Home', 'Write a letter', 'My letters', '☰ More'] };

test('a tap is refused under the keyboard or the tab bar, and a word finds the button, not the box', () => {
  const tree: AxNode = { type: 'Application', frame: { x: 0, y: 0, width: 402, height: 874 }, children: [
    { type: 'Button', AXLabel: 'Next question ›', frame: { x: 16, y: 790, width: 370, height: 48 } },
    { type: 'Button', AXLabel: 'Home, current tab', frame: { x: 0, y: 800, width: 100, height: 50 } },
    { type: 'StaticText', AXLabel: 'Your full name', frame: { x: 16, y: 200, width: 370, height: 20 } },
    { type: 'TextField', AXLabel: 'Your full name', AXValue: 'TEST', frame: { x: 16, y: 230, width: 370, height: 48 } },
    { type: 'Button', AXLabel: 'Print ›', frame: { x: 16, y: 300, width: 370, height: 48 } },
  ] };
  const els = elements(tree);
  assert.equal(clear(els, 'Next question ›', 'any', AP).ok, false, 'under the tab bar the app named');
  assert.equal(clear(els, 'Print ›', 'any', AP).ok, true);
  assert.equal(clear(els, 'Missing ›', 'any', AP).ok, false);
  assert.equal(find(els, 'Your full name', 'field')?.type, 'TextField');
  assert.equal(find(els, 'Your full name')?.type, 'StaticText');
  const kb: AxNode = { type: 'Group', AXUniqueId: 'inputView', frame: { x: 0, y: 280, width: 402, height: 300 }, children: [
    { type: 'Group', AXUniqueId: 'UIKeyboardLayoutStar Preview', frame: { x: 0, y: 290, width: 402, height: 233 }, children: [
      { type: 'Button', AXLabel: 'P', frame: { x: 360, y: 300, width: 40, height: 54 } }] }] };
  const withKb = elements({ ...tree, children: [...tree.children!, kb] });
  assert.deepEqual((clear(withKb, 'Print ›', 'any', AP) as { why: string }).why, 'keyboard');
  assert.equal(find(withKb, 'P'), undefined, 'a key of the keyboard is never a target');
  const down = (n: AxNode): AxNode => ({ ...n, frame: { ...n.frame!, y: n.frame!.y + 594 }, children: n.children?.map(down) });
  const closed = elements({ ...tree, children: [...tree.children!, down(kb)] });
  assert.equal(keyboard(closed), null, 'a closed keyboard below the screen covers nothing');
  assert.equal(clear(closed, 'Print ›', 'any', AP).ok, true);
});

test('words match as a person reads them: capitals drawn by a style are the same words, and the header is not the page', () => {
  const tree: AxNode = { type: 'Application', frame: { x: 0, y: 0, width: 402, height: 874 }, children: [
    { type: 'Button', AXLabel: 'Back', frame: { x: 20, y: 60, width: 70, height: 48 } },
    { type: 'ScrollArea', frame: { x: 0, y: 116, width: 402, height: 675 }, children: [
      { type: 'StaticText', AXLabel: 'QUESTION 1 OF 9', frame: { x: 16, y: 275, width: 370, height: 16 } },
      { type: 'Button', AXLabel: 'Under the header ›', frame: { x: 16, y: 70, width: 370, height: 30 } }] },
    { type: 'Button', AXLabel: 'Home, current tab', frame: { x: 0, y: 791, width: 101, height: 49 } },
  ] };
  const els = elements(tree);
  assert.equal(find(els, 'Question 1 of 9')?.text, 'QUESTION 1 OF 9');
  assert.ok(matches(els.find(e => e.text === 'QUESTION 1 OF 9')!, /^Question \d+ of \d+/));
  assert.equal(find(els, 'Question 2 of 9'), undefined);
  assert.equal((clear(els, 'Under the header ›', 'any', AP) as { why: string }).why, 'above');
  assert.deepEqual([region(els, AP).y1, region(els, AP).y2], [116, 789]);
  const noScroll = elements({ ...tree, children: [tree.children![0]!, tree.children![2]!] });
  assert.equal(region(noScroll, AP).y1, 112, 'the "Back" button (as iOS reads it) bounds the page from above');
  assert.equal(region(noScroll, AP).y2, 789, 'the named tab bar bounds it from below');
  assert.equal(region(noScroll, {}).y2, 874 - 34, 'an app with no tab bar: only the home indicator is kept clear');
});

test('a tab is one of the app\'s labels, as iOS reads it (open tab with ", current tab"), never a lookalike', () => {
  assert.equal(isTab(AP, 'Home'), true);
  assert.equal(isTab(AP, 'My letters, current tab'), true);
  assert.equal(isTab(AP, 'Home sweet home'), false);
  assert.equal(isTab({}, 'Home'), false);
  assert.equal(isTab({ tabs: ['a.b'] }, 'axb'), false, 'a label is words, never a pattern');
});

test('the app is named by its own Info.plist; an unreadable one is a TestError, never a guess', () => {
  const plist: Record<string, string> = { CFBundleIdentifier: 'com.example.app', CFBundleExecutable: 'Example' };
  assert.deepEqual(appIds('/x.app', k => ({ status: plist[k] ? 0 : 1, out: plist[k] ?? '', err: '' })), { bundleId: 'com.example.app', process: 'Example' });
  assert.throws(() => appIds('/x.app', () => ({ status: 1, out: '', err: 'no file' })), /no CFBundleIdentifier/);
});

test('OCR boxes come back in points', () => {
  assert.deepEqual(ocrLines('0.5 0.25 0.1 0.05\tCopy\n', 400, 800), [{ x: 200, y: 200, w: 40, h: 40, text: 'Copy' }]);
});

test('a drag AXe does not finish marks the finger as possibly still down', () => {
  const bin = mkdtempSync(join(tmpdir(), 'axe-')), was = process.env.PATH;
  writeFileSync(join(bin, 'axe'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'axe'), 0o755);
  process.env.PATH = `${bin}${delimiter}${was}`;
  try {
    const ui = new Ui({ udid: 'test' } as Sim, join(bin, 'flows'), () => {});
    assert.equal(ui.held, false);
    assert.throws(() => ui.swipeRaw(10, 500, 100), /swipe failed \(1\)/);
    assert.equal(ui.held, true);
  } finally { process.env.PATH = was; }
});
