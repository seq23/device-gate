// Copied from: approvalprep apps/mobile/scripts/device-gate/gate.ts @ bf376501. Changed: the app's checks, groups
// and words come from its gate folder (checks.ts, groups.json); the loop takes its Simulator and screen reader as
// arguments (runGate), so it is tested on Linux with fakes; a mutation counts as caught only when no try of its
// check passed (caught()).
// THE DEVICE GATE's runner: runs an app's checks on a booted iOS Simulator and writes <out>/checks.tsv (check,
// result, evidence), one row per check, for result.mjs.
// Each check runs on a clean install of its own, with a screen video, the last screen tree, a screenshot and the
// device log saved per try under <out>/evidence/<check>/try-<n>/. Every check runs to its end whatever another did
// (her words 29 Nov 2026: "get all bugs and errors in one go not stopping once it comes to one error").
// Results: pass | fail | not-run. not-run = the harness or the Simulator could not do its part (never a pass).
// A failure is tried again on a clean state: failing twice is a SUSPECTED APP BUG (see decide()).
// --expect-fail (mutation proof): the app was broken on purpose for these checks, and the run exits 0 only if every
// one of them is caught: at least one try failed and no try passed (not-run is not a red the mutation caused).
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Sim } from './sim';
import { BLIND, type Ui } from './ui';
import type { Attempt, Check, Ctx, Result } from './types';

/** What a check's tries add up to, or 'again' for one more try on a clean state.
 *  - a pass with no app failure before it: pass (a not-run before it was the harness, not the app);
 *  - an app failure: tried again; the same failure twice = fail, a SUSPECTED APP BUG; a pass after an app failure is
 *    still a fail (the app did the wrong thing once: unstable);
 *  - not-run: tried again, up to 3 tries; never a pass. */
export function decide(tries: Attempt[], max = 3): { result: Result | 'again'; why: string } {
  const fails = tries.filter(t => t.result === 'fail'), last = tries[tries.length - 1];
  if (!last) return { result: 'again', why: '' };
  if (last.result === 'pass') return fails.length
    ? { result: 'fail', why: `SUSPECTED APP BUG (unstable): failed on a clean state, then passed: ${fails.map(f => f.why).join(' | ')}` }
    : { result: 'pass', why: last.why };
  if (fails.length >= 2) return { result: 'fail', why: fails[0]!.why === fails[1]!.why
    ? `SUSPECTED APP BUG: failed twice the same way on a clean state: ${fails[0]!.why}`
    : `SUSPECTED APP BUG: failed twice on a clean state: ${fails.map(f => f.why).join(' | ')}` };
  if (tries.length >= max) return fails.length ? { result: 'fail', why: `failed once (${fails[0]!.why}); other tries not-run: ${tries.filter(t => t.result === 'not-run').map(t => t.why).join(' | ')}` }
    : { result: 'not-run', why: `test error on all ${tries.length} tries: ${tries.map(t => t.why).join(' | ')}` };
  return { result: 'again', why: '' };
}
/** Mutation proof: the broken app was caught by this check when at least one try failed and no try passed. A pass
 *  on any try means the check can miss the break; all not-run means the harness, not the break, stopped it.
 *  When `expectWhy` substrings are given (# expect: lines), at least one failing try must match every substring. */
export function caught(tries: Attempt[], expectWhy: string[] = []): boolean {
  const fails = tries.filter(t => t.result === 'fail');
  if (!fails.length || tries.some(t => t.result === 'pass')) return false;
  if (!expectWhy.length) return true;
  return fails.some(f => expectWhy.every(w => f.why.toLowerCase().includes(w.toLowerCase())));
}
/** One try of a check: its run, then every miss it noted on the way (Ctx.misses). Any miss is a fail with all of them
 *  in why, even when the walk later stopped on a test error: what the app got wrong was seen. */
export function attempt(run: () => string, misses: string[], log: (s: string) => void = () => {}): Attempt {
  let a: Attempt;
  try { a = { result: 'pass', why: run() }; }
  catch (e) {
    const err = e as Error & { kind?: string };
    a = { result: err.kind === 'app' ? 'fail' : 'not-run', why: `${err.kind === 'app' ? '' : 'test error: '}${err.message}` };
    if (!err.kind) log(String(err.stack));
  }
  if (!misses.length) return a;
  const all = `${misses.length} miss${misses.length > 1 ? 'es' : ''}: ${misses.join(' · ')}`;
  return { result: 'fail', why: a.result === 'pass' ? all : `${all}; then ${a.why}` };
}
/** Rule 0 on a pass: the journey was walked (steps) and its evidence is on disk; otherwise the try is not-run. */
export function evidenced(a: Attempt, steps: number, min: number, files: Record<string, number>): Attempt {
  if (a.result !== 'pass') return a;
  if (steps < min) return { result: 'not-run', why: `Rule 0: the check passed after ${steps} steps, under its minimum of ${min}: it did not walk the journey` };
  const missing = Object.entries(files).filter(([, size]) => !(size > 0)).map(([f]) => f);
  if (missing.length) return { result: 'not-run', why: `Rule 0: no evidence on disk (${missing.join(', ')})` };
  return a;
}
export const size = (f: string) => { try { return statSync(f).size; } catch { return 0; } };

/** What runGate needs from the machine: on a Mac the real Simulator and AXe; in a unit test, fakes. */
export interface Deps {
  sim: Sim;
  /** A screen reader for one try, saving its flows under `dir`. */
  ui(dir: string): Ui;
  /** Crash reports of the app written since `since` (ms). */
  crashes(since: number): string[];
  crashSummary(file: string): string;
  ocr: string; pdftext: string;
}
export interface GateRun { final: Record<string, Attempt>; tries: Record<string, Attempt[]>; exit: 0 | 1; summary: string }
/** Runs every named check to its end (tries decided by decide()), appending each check's row to <out>/checks.tsv as
 *  it ends. exit 0 only when every check passed (or, with expectFail, every check caught its mutation). No check
 *  named = exit 1 with a NAMED STOP summary (Rule 0: a run that checked nothing is never green). */
export async function runGate(o: { names: string[]; checks: Record<string, Check>; out: string; app: string; gateApp?: string; deps: Deps;
  expectFail?: boolean; expectWhy?: string[]; log?: (s: string) => void }): Promise<GateRun> {
  const { names, checks, out, app, deps } = o, gateApp = o.gateApp ?? app, log = o.log ?? (() => {});
  mkdirSync(out, { recursive: true });
  const tsv = join(out, 'checks.tsv'); writeFileSync(tsv, '');
  const final: Record<string, Attempt> = {}, all: Record<string, Attempt[]> = {};
  const unknown = names.filter(n => !checks[n]);
  if (!names.length || unknown.length) return { final, tries: all, exit: 1, summary: `NAMED STOP [GATE_UNKNOWN_CHECK] ${unknown.join(', ') || 'no check named'}` };
  for (const name of names) {
    const check = checks[name]!, tries: Attempt[] = [];
    let d = decide(tries);
    while (d.result === 'again') {
      const n = tries.length + 1, work = join(out, 'evidence', name, `try-${n}`); mkdirSync(work, { recursive: true });
      log(`── ${name}, try ${n}`);
      const ui = deps.ui(join(work, 'flows'));
      const video = deps.sim.record(join(work, 'screen.mp4')), started = Date.now();
      const ctx: Ctx = { sim: deps.sim, ui, app, storeApp: app, gateApp, work, log, ocr: deps.ocr, pdftext: deps.pdftext, misses: [] };
      let a = attempt(() => check.run(ctx), ctx.misses, log);
      ui.saveTree(join(work, 'final-tree.json')); deps.sim.screenshot(join(work, 'final.png'));
      // A crash of the app during the try is an app failure, whatever the check was doing.
      deps.sim.deviceLog(join(work, 'device.log'), Math.ceil((Date.now() - started) / 1000) + 5);
      const crashes = deps.crashes(started);
      crashes.forEach((f, k) => copyFileSync(f, join(work, `crash-${k + 1}.ips`)));
      if (crashes.length) { const head = deps.crashSummary(crashes[0]!); log(`the app crashed: ${head}`); if (a.result !== 'fail') a = { result: 'fail', why: `the app crashed (crash-1.ips): ${head}; the check had said: ${a.why}` }; }
      await video.stop();
      a = evidenced(a, ui.steps, check.min, { 'screen.mp4': size(join(work, 'screen.mp4')), 'final.png': size(join(work, 'final.png')) });
      log(`${name}, try ${n}: ${a.result} (${ui.steps} steps) — ${a.why}`);
      tries.push(a); d = decide(tries);
      // A held finger outlives the app and the reinstall, so it is cleared even after a check's last try.
      if (ui.held) deps.sim.reboot('a tap, drag or type did not finish');
      else if (d.result === 'again' && a.why.includes(BLIND)) deps.sim.reboot();
    }
    all[name] = tries;
    final[name] = { result: d.result as Result, why: `${d.why} (tries: ${tries.map(t => t.result).join(', ')}; evidence/${name}/)` };
    appendFileSync(tsv, `${name}\t${final[name]!.result}\t${final[name]!.why.replace(/[\t\n]/g, ' ')}\n`);
  }
  const lines = Object.entries(final).map(([name, r]) => `${r.result.padEnd(7)} ${name}: ${r.why}`);
  if (o.expectFail) {
    const missed = names.filter(n => !caught(all[n]!, o.expectWhy));
    return { final, tries: all, exit: missed.length ? 1 : 0, summary: [...lines, missed.length
      ? `MUTATION NOT CAUGHT: ${missed.map(n => `${n} (tries: ${all[n]!.map(t => t.result).join(', ')})`).join(', ')}`
      : `MUTATION CAUGHT: ${names.join(', ')} failed on every try that ran`].join('\n') };
  }
  return { final, tries: all, exit: names.every(n => final[n]!.result === 'pass') ? 0 : 1, summary: lines.join('\n') };
}

/** The app's crash reports macOS wrote for the Simulator since `since` (~/Library/Logs/DiagnosticReports), by the
 *  app's process name. */
export function crashReports(since: number, process: string, dir = join(homedir(), 'Library', 'Logs', 'DiagnosticReports')): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.toLowerCase().startsWith(process.toLowerCase()) && /\.(ips|crash)$/i.test(f)).map(f => join(dir, f)).filter(f => statSync(f).mtimeMs >= since - 1000);
}
/** One line from a crash report: the exception and the first frames of the crashed thread. */
export function crashSummary(file: string): string {
  const raw = readFileSync(file, 'utf8'), nl = raw.indexOf('\n');
  try {
    const b = JSON.parse(raw.slice(nl + 1)) as { exception?: { type?: string; signal?: string }; asi?: Record<string, string[]>; termination?: { indicator?: string };
      faultingThread?: number; threads?: { frames?: { symbol?: string; imageIndex?: number }[] }[]; usedImages?: { name?: string }[] };
    const fr = (b.threads?.[b.faultingThread ?? 0]?.frames ?? []).slice(0, 6).map(f => f.symbol ?? b.usedImages?.[f.imageIndex ?? -1]?.name ?? '?');
    return [b.exception?.type, b.exception?.signal, b.termination?.indicator, Object.values(b.asi ?? {}).flat().join(' ').slice(0, 300), fr.join(' < ')].filter(Boolean).join(' | ');
  } catch { return raw.slice(0, 300).replace(/\s+/g, ' '); }
}
