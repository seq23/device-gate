// Copied from: approvalprep apps/mobile/scripts/device-gate/sim.ts @ bf376501. Changed: the app's bundle id and
// process name come from the built .app's own Info.plist (appIds), so no app is named here.
// THE DEVICE GATE's Simulator hands (src/gate.ts): install, wipe, the app's container, links, video.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A harness or system problem (a tap that cannot be made clear, a Simulator that does not answer): the check is
 *  not-run with this reason, never passed and never called an app failure. */
export class TestError extends Error { readonly kind = 'test'; }
/** A live network/service problem (never an app failure): retried as not-run. */
export class NetworkError extends TestError {}
/** The app did the wrong thing: the check fails. */
export class AppFail extends Error { readonly kind = 'app'; }

export function run(cmd: string, args: string[], { timeout = 120_000, input }: { timeout?: number; input?: string } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, input, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? -1, out: r.stdout ?? '', err: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Every file under `dir` (depth-first), for finding the app's databases and PDFs inside its container. */
export function filesUnder(dir: string, depth = 6): string[] {
  if (!existsSync(dir) || depth < 0) return [];
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    try { if (statSync(p).isDirectory()) out.push(...filesUnder(p, depth - 1)); else out.push(p); } catch { /* gone while reading */ }
  }
  return out;
}

/** The app under test, as its own Info.plist names it. */
export interface AppIds { bundleId: string; process: string }
/** Reads CFBundleIdentifier and CFBundleExecutable from <App>.app/Info.plist (plutil, macOS). A missing or unreadable
 *  plist is a TestError: no check can run on an app it cannot name. */
export function appIds(app: string, read = (key: string) => run('plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Info.plist')])): AppIds {
  const get = (key: string) => { const r = read(key), v = r.out.trim(); if (r.status !== 0 || !v) throw new TestError(`${app}: no ${key} in its Info.plist`); return v; };
  return { bundleId: get('CFBundleIdentifier'), process: get('CFBundleExecutable') };
}

/** How long iOS may take to finish processing an install before the gate stops with SIMULATOR_NOT_SETTLED. Measured
 *  from simctl install returning to the first settle signal, over the installs in saved gate evidence (ApprovalPrep,
 *  KeepMyProof, A Player Mode, 7-10 Dec 2026): 2-51 s on most, 61, 85, 97, 116 s on some, 193 s at worst (approvalprep gate run
 *  48612198957, group C; every tap before it reached the app ~28 s late). 240 s = the worst seen + 25%. */
export const INSTALL_SETTLE_MS = 240_000;
/** One entry of `log show --style ndjson` (only the fields read here). */
interface LogEntry { timestamp?: string; processImagePath?: string; eventMessage?: string }
/** The log entries that say iOS finished processing the install of `bundleId`, logged at or after `after` (ms):
 *  searchd's "Apps changed" listing it (Spotlight indexed the new app) or appleaccountd's "App Install Observer" naming
 *  it. Every other line, an unreadable line, or a line with no readable time is not a signal. */
export function settleSignals(ndjson: string, bundleId: string, after: number): string[] {
  const out: string[] = [];
  for (const line of ndjson.split('\n')) {
    let e: LogEntry;
    try { e = JSON.parse(line) as LogEntry; } catch { continue; }
    const proc = (e.processImagePath ?? '').split('/').pop(), msg = e.eventMessage ?? '';
    // "2026-12-10 23:14:03.632000-0600" → an absolute time (the offset is in the entry, so no time zone is assumed).
    const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d{1,3})?)\d*([+-]\d\d)(\d\d)$/.exec(e.timestamp ?? '');
    const at = m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : NaN;
    if (!(at >= after) || !msg.includes(bundleId)) continue;
    if ((proc === 'searchd' && msg.includes('Apps changed')) || (proc === 'appleaccountd' && msg.includes('App Install Observer')))
      out.push(`${proc} ${Math.round((at - after) / 1000)} s after the install`);
  }
  return out;
}
/** Waits until the Simulator's log shows iOS finished processing an install that returned at `installed` (ms), polling
 *  `read(seconds back)` every `every` ms. Until then the Simulator is still busy with it (searchd, appleaccountd,
 *  assetsd...): taps sent meanwhile reached the app ~28 s late and the first check failed with no app fault
 *  (approvalprep #248, gate run 48612198957). No signal by `deadline` = TestError NAMED STOP SIMULATOR_NOT_SETTLED:
 *  the try is not-run, never a pass and never an app failure. A log that cannot be read is never taken as settled. */
export function waitInstallSettled(o: { bundleId: string; installed: number; read: (secsBack: number) => { status: number; out: string; err: string };
  deadline?: number; every?: number; now?: () => number; wait?: (ms: number) => void }): string {
  const { bundleId, installed, read } = o, deadline = o.deadline ?? INSTALL_SETTLE_MS, every = o.every ?? 2_000, now = o.now ?? Date.now, wait = o.wait ?? pause;
  const after = installed - 1_000; // the host and the Simulator share one clock; 1 s of slack, still after the uninstall
  let lastErr = '';
  for (;;) {
    const r = read(Math.ceil((now() - after) / 1000) + 2);
    if (r.status !== 0) lastErr = (r.err || r.out).trim().slice(0, 200) || `log show exited ${r.status}`;
    else { const s = settleSignals(r.out, bundleId, after); if (s.length) return `install settled: ${s[0]}`; }
    if (now() - installed >= deadline) throw new TestError(`NAMED STOP [SIMULATOR_NOT_SETTLED] iOS had not finished processing the install of ${bundleId} ${Math.round(deadline / 1000)} s after it (no searchd "Apps changed" or appleaccountd "App Install Observer" line naming it${lastErr ? `; the log could not be read: ${lastErr}` : ''}); nothing was judged`);
    wait(every);
  }
}

export class Sim {
  constructor(readonly udid: string, readonly ids: AppIds, private log: (s: string) => void = () => {}) {}
  simctl(args: string[], ok = true, timeout = 120_000) {
    const r = run('xcrun', ['simctl', ...args], { timeout });
    if (ok && r.status !== 0) throw new TestError(`simctl ${args[0]} failed (${r.status}): ${(r.err || r.out).trim().slice(0, 300)}`);
    return r;
  }
  private points?: { w: number; h: number };
  /** The screen's size in points: its pixels over its scale, as the Simulator's own environment says them. */
  screen(): { w: number; h: number } {
    if (this.points) return this.points;
    const read = (name: string) => Number(this.simctl(['getenv', this.udid, `SIMULATOR_MAINSCREEN_${name}`]).out.trim());
    const w = read('WIDTH'), h = read('HEIGHT'), scale = read('SCALE');
    if (!(w > 0 && h > 0 && scale > 0)) throw new TestError(`the Simulator gave no screen size (width ${w}, height ${h}, scale ${scale})`);
    return this.points = { w: w / scale, h: h / scale };
  }
  terminate() { this.simctl(['terminate', this.udid, this.ids.bundleId], false); }
  /** Shut the Simulator down and boot it again (apps, their data and settings stay). AXe's view of the app can go
   *  blank for the rest of a run (keepmyproof gate run 46188281479). */
  reboot(why = 'AXe saw nothing on screen') {
    this.log(`rebooting the Simulator (${why})`);
    this.simctl(['shutdown', this.udid], false); this.simctl(['boot', this.udid]); this.simctl(['bootstatus', this.udid, '-b'], true, 300_000);
  }
  launch() { this.simctl(['launch', this.udid, this.ids.bundleId]); }
  /** A clean app state: the app deleted (all its data with it), the build installed. */
  freshInstall(app: string) {
    this.terminate(); this.simctl(['uninstall', this.udid, this.ids.bundleId], false);
    this.install(app);
  }
  /** A clean app state without reinstalling: wipes files inside the app's data container. */
  cleanState() {
    this.terminate();
    const dir = this.container();
    for (const sub of ['Documents', 'Library', 'tmp']) {
      const p = join(dir, sub);
      if (!existsSync(p)) continue;
      for (const entry of readdirSync(p)) {
        try { rmSync(join(p, entry), { recursive: true, force: true }); } catch { /* system-held */ }
      }
    }
  }
  /** Grant, revoke, or reset a Simulator privacy permission (e.g. microphone, photos). */
  privacy(action: 'grant' | 'revoke' | 'reset', service: string) {
    this.simctl(['privacy', this.udid, action, service, this.ids.bundleId]);
  }
  /** Launch another installed app by bundle id (e.g. com.apple.DocumentsApp). */
  openOther(bundleId: string) { this.simctl(['launch', this.udid, bundleId]); }
  /** Installs the build, then waits until iOS has finished processing the install (waitInstallSettled), so no check
   *  starts while the Simulator is still busy with it. */
  install(app: string) {
    if (!existsSync(app)) throw new TestError(`no app at ${app}`);
    this.simctl(['install', this.udid, app]);
    const installed = Date.now();
    this.log(waitInstallSettled({ bundleId: this.ids.bundleId, installed, read: secs => run('xcrun', ['simctl', 'spawn', this.udid, 'log', 'show',
      '--style', 'ndjson', '--last', `${secs}s`, '--predicate',
      `(process == "searchd" OR process == "appleaccountd") AND eventMessage CONTAINS "${this.ids.bundleId}"`], { timeout: 60_000 }) }));
  }
  /** A link into the app, as a person's tap on one would open it. */
  openUrl(url: string) { this.simctl(['openurl', this.udid, url]); }
  container(): string {
    const r = this.simctl(['get_app_container', this.udid, this.ids.bundleId, 'data']);
    const c = r.out.trim(); if (!c || !existsSync(c)) throw new TestError('the app has no data container');
    return c;
  }
  /** The app's own SQLite file by name (expo-sqlite keeps it under Documents/SQLite), or null when it was never made. */
  database(name: string): string | null { return filesUnder(this.container()).find(f => f.endsWith(`/${name}`)) ?? null; }
  /** One number from the app's database, read on the host with the system sqlite3 (WAL included). */
  count(name: string, sql: string): number {
    const db = this.database(name);
    if (!db) throw new TestError(`no ${name} in the app's container`);
    const r = run('sqlite3', ['-readonly', db, sql]);
    const n = Number(r.out.trim());
    if (r.status !== 0 || !Number.isInteger(n)) throw new TestError(`sqlite3 could not read ${name}: ${(r.err || r.out).trim().slice(0, 200)}`);
    return n;
  }
  /** The PDFs the app wrote anywhere in its container since `since`. */
  pdfsSince(since: number): string[] {
    return filesUnder(this.container()).filter(f => f.toLowerCase().endsWith('.pdf')).filter(f => statSync(f).mtimeMs >= since - 1000);
  }
  /** The Simulator's unified log for the last `secs` seconds about the app, written to `file`; never fails the try. */
  deviceLog(file: string, secs: number) {
    const r = spawnSync('xcrun', ['simctl', 'spawn', this.udid, 'log', 'show', '--style', 'compact', '--last', `${secs}s`, '--predicate',
      `process == "${this.ids.process}" OR eventMessage CONTAINS[c] "${this.ids.bundleId}"`],
      { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    try { writeFileSync(file, (r.stdout || '') + (r.stderr ? `\n[stderr] ${r.stderr}` : '')); } catch { /* evidence only */ }
  }
  screenshot(file: string) { this.simctl(['io', this.udid, 'screenshot', file], false); }
  /** Screen video of one check attempt; stop() finishes the file. */
  record(file: string): { stop(): Promise<void> } {
    const p: ChildProcess = spawn('xcrun', ['simctl', 'io', this.udid, 'recordVideo', '--codec=h264', '--force', file], { stdio: 'ignore' });
    return { stop: async () => {
      if (p.exitCode !== null) return;
      p.kill('SIGINT');
      await Promise.race([new Promise(r => p.once('exit', r)), sleep(15_000)]);
      if (p.exitCode === null) { p.kill('SIGKILL'); this.log(`video ${file}: recorder did not finish in 15 s`); }
    } };
  }
}
