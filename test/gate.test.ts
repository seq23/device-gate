// The runner's own logic on Linux (no Simulator): how tries add up, misses collected in one go, Rule 0 on a pass and
// on a run with nothing to check, every check runs whatever another did, and the mutation-caught rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attempt, caught, decide, evidenced, runGate, type Deps } from '../src/gate';
import { AppFail, TestError, type Sim } from '../src/sim';
import type { Ui } from '../src/ui';
import type { Attempt, Check } from '../src/types';
import { miss, want } from '../src/steps';

const P = (why = 'ok'): Attempt => ({ result: 'pass', why }), F = (why = 'x'): Attempt => ({ result: 'fail', why }), N = (why = 'n'): Attempt => ({ result: 'not-run', why });

test('a check passes only on a clean pass; an app failure twice is a fail; harness errors are never a pass', () => {
  assert.equal(decide([P()]).result, 'pass');
  assert.equal(decide([N(), P()]).result, 'pass');
  assert.equal(decide([F('a')]).result, 'again');
  assert.match(decide([F('a'), F('a')]).why, /SUSPECTED APP BUG: failed twice the same way/);
  assert.equal(decide([F('a'), P()]).result, 'fail');
  assert.equal(decide([N(), N(), N()]).result, 'not-run');
  assert.equal(decide([F(), N(), N()]).result, 'fail');
});

test('every miss in a check is reported in one go: misses fail the try with all of them, even after a later stop', () => {
  assert.deepEqual(attempt(() => 'walked', []), { result: 'pass', why: 'walked' });
  const two = attempt(() => 'walked', ['Home lists Kit A: missing', 'the self-help line: missing']);
  assert.equal(two.result, 'fail');
  assert.match(two.why, /^2 misses: Home lists Kit A: missing · the self-help line: missing$/);
  const thenStuck = attempt(() => { throw new TestError('waited 30 s for the draft'); }, ['the PDF does not hold "TEST name"']);
  assert.equal(thenStuck.result, 'fail', 'a miss seen before a harness stop is still the app failing');
  assert.match(thenStuck.why, /the PDF does not hold "TEST name".*then test error: waited 30 s/);
  assert.equal(attempt(() => { throw new TestError('AXe saw nothing'); }, []).result, 'not-run');
  const app = attempt(() => { throw new AppFail('no Restore purchase'); }, ['buy button missing']);
  assert.equal(app.result, 'fail'); assert.match(app.why, /buy button missing.*then no Restore purchase/);
});

test('Rule 0: a pass with too few steps or no video/screenshot on disk is not-run', () => {
  assert.equal(evidenced(P(), 20, 10, { 'screen.mp4': 10, 'final.png': 5 }).result, 'pass');
  assert.equal(evidenced(P(), 3, 10, { 'screen.mp4': 10, 'final.png': 5 }).result, 'not-run');
  assert.equal(evidenced(P(), 20, 10, { 'screen.mp4': 0, 'final.png': 5 }).result, 'not-run');
  assert.equal(evidenced(F(), 0, 10, {}).result, 'fail');
});

test('mutation caught = at least one try failed and no try passed', () => {
  assert.equal(caught([F(), F()]), true);
  assert.equal(caught([F(), N(), N()]), true);
  assert.equal(caught([F(), P()]), false, 'a pass on a later try: the check can miss the break (its final result is still "fail")');
  assert.equal(decide([F(), P()]).result, 'fail', 'so a final "fail" alone is not enough to call it caught');
  assert.equal(caught([N(), P()]), false);
  assert.equal(caught([N(), N(), N()]), false, 'all not-run: the harness stopped it, not the break');
  assert.equal(caught([]), false);
});

// ── the loop, with a fake Simulator and screen reader ────────────────────────────────────────────────────────────
function fakeDeps(opts: { crash?: string[] } = {}): Deps & { reboots: number } {
  const d = {
    reboots: 0,
    sim: { record: (f: string) => { writeFileSync(f, 'video'); return { stop: async () => {} }; }, screenshot: (f: string) => writeFileSync(f, 'png'),
      deviceLog: (f: string) => writeFileSync(f, ''), reboot: () => { d.reboots++; } } as unknown as Sim,
    ui: () => ({ steps: 0, saveTree: (f: string) => writeFileSync(f, '{}') }) as unknown as Ui,
    crashes: () => opts.crash ?? [], crashSummary: () => 'EXC_CRASH', ocr: '/nope/ocr', pdftext: '/nope/pdftext',
  };
  return d;
}
const walk = (steps: number, then: () => string): Check['run'] => c => { c.ui.steps += steps; return then(); };
const out = () => mkdtempSync(join(tmpdir(), 'gate-'));
const tsv = (dir: string) => readFileSync(join(dir, 'checks.tsv'), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t').slice(0, 2));

test('every check runs to its end whatever another did, one checks.tsv row each, in order', async () => {
  const runs: string[] = [];
  const checks: Record<string, Check> = {
    a: { min: 1, run: walk(2, () => { runs.push('a'); throw new AppFail('a broke'); }) },
    b: { min: 1, run: walk(2, () => { runs.push('b'); throw new TestError('AXe saw nothing on screen: blind'); }) },
    c: { min: 1, run: c => { runs.push('c'); c.ui.steps += 2; miss(c, 'first miss'); miss(c, 'second miss'); return 'walked'; } },
    d: { min: 1, run: walk(2, () => { runs.push('d'); return 'fine'; }) },
  };
  const o = out(), deps = fakeDeps();
  const r = await runGate({ names: ['a', 'b', 'c', 'd'], checks, out: o, app: '/x.app', deps });
  assert.deepEqual(tsv(o), [['a', 'fail'], ['b', 'not-run'], ['c', 'fail'], ['d', 'pass']]);
  assert.deepEqual(runs, ['a', 'a', 'b', 'b', 'b', 'c', 'c', 'd'], 'a failing or blind check never stops the ones after it');
  assert.match(r.final.c!.why, /2 misses: first miss · second miss/);
  assert.equal(deps.reboots, 2, 'a blind try reboots the Simulator before the next try');
  assert.equal(r.exit, 1);
});

test('a tap or drag AXe did not finish reboots the Simulator before anything else, after a last try too', async () => {
  const deps = fakeDeps(), seen: number[] = [];
  const cut = (c: Parameters<Check['run']>[0]): never => { (c.ui as Ui).held = true; throw new TestError('swipe failed (-1): spawnSync axe ETIMEDOUT'); };
  const checks: Record<string, Check> = {
    a: { min: 1, run: c => { seen.push(deps.reboots); c.ui.steps += 2; return cut(c); } },
    b: { min: 1, run: walk(2, () => { seen.push(deps.reboots); return 'fine'; }) },
  };
  await runGate({ names: ['a', 'b'], checks, out: out(), app: '/x.app', deps });
  assert.deepEqual(seen, [0, 1, 2, 3], 'every cut-off try is followed by a reboot, the third one before check b');
});

test('a run passes only when every check passed with its evidence and steps', async () => {
  const ok = { min: 2, run: walk(3, () => 'ok') };
  assert.equal((await runGate({ names: ['a', 'b'], checks: { a: ok, b: ok }, out: out(), app: '/x.app', deps: fakeDeps() })).exit, 0);
  const lazy = { min: 5, run: walk(1, () => 'ok') };
  const r = await runGate({ names: ['a', 'lazy'], checks: { a: ok, lazy }, out: out(), app: '/x.app', deps: fakeDeps() });
  assert.equal(r.final.lazy!.result, 'not-run'); assert.equal(r.exit, 1);
});

test('an app crash during a try is a fail even when the check said pass', async () => {
  const o = out(), crash = join(o, 'App-1.ips'); writeFileSync(crash, 'x');
  const r = await runGate({ names: ['a'], checks: { a: { min: 1, run: walk(2, () => 'ok') } }, out: o, app: '/x.app', deps: fakeDeps({ crash: [crash] }) });
  assert.equal(r.final.a!.result, 'fail'); assert.match(r.final.a!.why, /the app crashed/);
});

test('Rule 0: a run with zero checks, or a name that is not a check, is red with a NAMED STOP and an empty checks.tsv', async () => {
  const o = out();
  const none = await runGate({ names: [], checks: { a: { min: 1, run: () => 'ok' } }, out: o, app: '/x.app', deps: fakeDeps() });
  assert.equal(none.exit, 1); assert.match(none.summary, /NAMED STOP \[GATE_UNKNOWN_CHECK\] no check named/);
  assert.equal(readFileSync(join(o, 'checks.tsv'), 'utf8'), '');
  const typo = await runGate({ names: ['a', 'zz'], checks: { a: { min: 1, run: () => 'ok' } }, out: out(), app: '/x.app', deps: fakeDeps() });
  assert.equal(typo.exit, 1); assert.match(typo.summary, /GATE_UNKNOWN_CHECK\] zz/);
  const none2 = await runGate({ names: [], checks: {}, out: out(), app: '/x.app', deps: fakeDeps(), expectFail: true });
  assert.equal(none2.exit, 1, 'a mutation run with nothing to check is never "caught"');
});

test('mutation mode: exit 0 only when every check is caught; a pass on any try is NOT CAUGHT', async () => {
  const broken = { min: 1, run: walk(2, () => { throw new AppFail('broken'); }) };
  const yes = await runGate({ names: ['a', 'b'], checks: { a: broken, b: broken }, out: out(), app: '/x.app', deps: fakeDeps(), expectFail: true });
  assert.equal(yes.exit, 0); assert.match(yes.summary, /MUTATION CAUGHT: a, b/);
  let n = 0;
  const flaky = { min: 1, run: walk(2, () => { if (n++ === 0) throw new AppFail('once'); return 'ok'; }) };
  const no = await runGate({ names: ['a', 'flaky'], checks: { a: broken, flaky }, out: out(), app: '/x.app', deps: fakeDeps(), expectFail: true });
  assert.equal(no.final.flaky!.result, 'fail', 'decide() calls it fail (unstable) …');
  assert.equal(no.exit, 1, '… but a try passed, so the mutation was not caught');
  assert.match(no.summary, /MUTATION NOT CAUGHT: flaky \(tries: fail, pass\)/);
  const blind = { min: 1, run: walk(2, () => { throw new TestError('simctl failed'); }) };
  const nr = await runGate({ names: ['blind'], checks: { blind }, out: out(), app: '/x.app', deps: fakeDeps(), expectFail: true });
  assert.equal(nr.exit, 1, 'all not-run is not caught');
});

test('want() notes a miss and walks on; it never throws', () => {
  const c = { misses: [] as string[], log: () => {}, ui: { seek: () => undefined, tree: () => [] } } as never;
  assert.equal(want(c, 'Restore ›', 'Settings'), undefined);
  assert.equal((c as { misses: string[] }).misses.length, 1);
});

test('v1.1.0: caught() honors expectWhy and runGate passes gateApp alongside storeApp/app', async () => {
  assert.equal(caught([{ result: 'fail', why: 'missing price label' }], ['price']), true);
  assert.equal(caught([{ result: 'fail', why: 'different error' }], ['price']), false);
  let seen: { app: string; storeApp: string; gateApp: string } | undefined;
  const two = { min: 1, run: (c: { app: string; storeApp: string; gateApp: string; ui: { steps: number } }) => { c.ui.steps += 1; seen = { app: c.app, storeApp: c.storeApp, gateApp: c.gateApp }; return 'ok'; } };
  const r = await runGate({ names: ['two'], checks: { two: two as never }, out: out(), app: '/store.app', gateApp: '/gate.app', deps: fakeDeps() });
  assert.equal(r.exit, 0);
  assert.deepEqual(seen, { app: '/store.app', storeApp: '/store.app', gateApp: '/gate.app' });
});
