// Ending typing on a starved Simulator, with the real Ui against a stand-in `axe` (test/fixtures/fake-axe.mjs).
// aplayer-mode gate run 48738939329 (11 Dec, delete-account try 1): the keyboard was already below the screen (iOS
// treats the Simulator as having a hardware keyboard once AXe types), the end-typing tap was held by iOS and let go
// with the "Email me a 6-digit code" tap 7 ms apart, and that press was lost: "Verify and continue" never showed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ui } from '../src/ui';
import { TestError, type Sim } from '../src/sim';

const fake = join(__dirname, 'fixtures', 'fake-axe.mjs');

function rig(keyboard: 'hidden' | 'visible' | 'stuck', holdReads: number) {
  const dir = mkdtempSync(join(tmpdir(), 'dg-kb-'));
  writeFileSync(join(dir, 'axe'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(join(dir, 'axe'), 0o755);
  const state = join(dir, 'state.json');
  writeFileSync(state, JSON.stringify({ screen: 'email', value: '', keyboard, holdReads, held: null, taps: [], delivered: [], lost: [] }));
  process.env.PATH = `${dir}:${process.env.PATH}`;
  process.env.FAKE_AXE_STATE = state;
  const ui = new Ui({ udid: 'fake', screen: () => ({ w: 402, h: 874 }) } as unknown as Sim, join(dir, 'work'), () => {});
  return { ui, st: () => JSON.parse(readFileSync(state, 'utf8')) };
}

test('run 48738939329: with the keyboard below the screen, typing sends no end-typing tap, so the next press is not lost', () => {
  const { ui, st } = rig('hidden', 8); // a held edge tap goes on the next tap, or at the gate's timeout (~8 reads)
  ui.type('Email address', 'gate@example.com');
  ui.tap('Email me a 6-digit code');
  const next = ui.waitFor((els) => els.find((e) => e.text === 'Verify and continue'), 30_000, 'code step', false);
  assert.ok(next, `the press reached the app (taps ${st().taps.length}, lost ${st().lost.length})`);
  assert.equal(st().lost.length, 0, 'no tap was lost');
});

test('a keyboard really on screen still gets the end-typing tap and closes', () => {
  const { ui, st } = rig('visible', 0);
  ui.type('Email address', 'gate@example.com');
  assert.equal(st().keyboard, 'hidden');
  assert.equal(st().taps.length, 2, 'one tap to focus the box, one to end typing');
});

test('a keyboard that never closes is a named stop after 3 taps, never a pass', () => {
  const { ui, st } = rig('stuck', 0);
  assert.throws(() => ui.type('Email address', 'gate@example.com'), (e) => e instanceof TestError && /keyboard would not close/.test(e.message));
  assert.equal(st().taps.length, 1 + 3, 'one focus tap, then 3 end-typing taps');
});
