// THE DEVICE GATE's command line, run with tsx from an app's own node_modules (.github/workflows/gate.yml):
//   cli.ts lint --dir <gate folder>                               the folder's config is runnable (exit 1 + problems)
//   cli.ts plan --dir <gate folder> [--mutate none|all|<names>] [--group all|<names>]
//                                                                 prints the jobs' matrix as JSON (after lint)
//   cli.ts run  --dir <gate folder> --udid <udid> --app <App.app> --out <dir> (--group <g> | --checks <a,b>) [--expect-fail]
// The gate folder holds the app's checks.ts (CHECKS, optional LAYOUT), groups.json and mutations/*.patch.
// Exit codes: 0 pass, 1 a check (or the config) is not right, 2 NAMED STOP (the harness could not start).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appIds, run, Sim } from './sim';
import { Ui } from './ui';
import { crashReports, crashSummary, runGate } from './gate';
import { gitApplies, lint, plan, readGroups, readMutations } from './config';
import type { ChecksModule } from './types';

const argv = process.argv.slice(2), cmd = argv[0];
const arg = (n: string) => { const i = argv.indexOf(n); return i > 0 ? argv[i + 1] : undefined; };
const args = (n: string) => { const out: string[] = []; for (let i = 0; i < argv.length - 1; i++) if (argv[i] === n) out.push(argv[i + 1]!); return out; };
const stop = (s: string): never => { console.log(s); process.exit(2); };

async function load(dir: string): Promise<ChecksModule> {
  const m = await import(pathToFileURL(join(dir, 'checks.ts')).href) as ChecksModule & { default?: ChecksModule };
  const mod = m.CHECKS ? m : m.default ?? m;
  if (!mod.CHECKS || typeof mod.CHECKS !== 'object') stop(`NAMED STOP [GATE_NO_CHECKS] ${dir}/checks.ts exports no CHECKS`);
  return mod;
}
function problems(dir: string, mod: ChecksModule): string[] {
  try { return lint(Object.keys(mod.CHECKS), readGroups(dir), readMutations(dir), gitApplies(dir)); }
  catch (e) { return [`the gate folder could not be read: ${(e as Error).message}`]; }
}

async function main() {
  const dir = resolve(arg('--dir') ?? stop('NAMED STOP [GATE_USAGE] --dir <gate folder> is needed'));
  const mod = await load(dir);
  if (cmd === 'lint' || cmd === 'plan') {
    const p = problems(dir, mod);
    if (p.length) { for (const l of p) console.log(`problem ${l}`); process.exit(1); }
    if (cmd === 'lint') { console.log(`ok: ${Object.keys(mod.CHECKS).length} checks, ${Object.keys(readGroups(dir)).length} groups, ${readMutations(dir).length} mutations`); return; }
    try { console.log(JSON.stringify(plan(readGroups(dir), readMutations(dir), arg('--mutate') ?? 'none', arg('--group') ?? 'all'))); }
    catch (e) { stop((e as Error).message); }
    return;
  }
  if (cmd !== 'run') stop(`NAMED STOP [GATE_USAGE] unknown command "${cmd ?? ''}" (lint, plan or run)`);
  const udid = arg('--udid') ?? stop('NAMED STOP [GATE_USAGE] --udid is needed'), app = resolve(arg('--app') ?? stop('NAMED STOP [GATE_USAGE] --app is needed'));
  const gateApp = arg('--gate-app') ? resolve(arg('--gate-app')!) : app;
  const expectWhy = args('--expect-why');
  const out = resolve(arg('--out') ?? 'gate-out');
  const groups = readGroups(dir), names = arg('--checks')?.split(',').filter(Boolean) ?? groups[arg('--group') ?? ''] ?? [];
  if (run('xcrun', ['simctl', 'list', 'devices', udid]).out.indexOf('Booted') < 0) stop(`NAMED STOP [GATE_NO_SIMULATOR] ${udid} is not a booted Simulator`);
  mkdirSync(out, { recursive: true });
  const logFile = join(out, 'gate.log');
  const log = (s: string) => { const line = `${new Date().toISOString().slice(11, 19)} ${s}`; console.log(line); appendFileSync(logFile, line + '\n'); };
  const ids = (() => { try { return appIds(app); } catch (e) { return stop(`NAMED STOP [GATE_NO_APP] ${(e as Error).message}`); } })();
  // Vision OCR (system sheets) and PDFKit (PDFs), compiled once. Not built = every check that needs one is not-run
  // (run() fails on a missing binary), never a pass.
  const ocr = join(out, 'ocr'), pdftext = join(out, 'pdftext');
  for (const [src, bin] of [['ocr.swift', ocr], ['pdftext.swift', pdftext]] as const) {
    const built = run('swiftc', ['-O', join(__dirname, src), '-o', bin], { timeout: 300_000 });
    if (built.status !== 0) log(`${src} did not build: ${built.err.slice(0, 300)}`);
  }
  const sim = new Sim(udid, ids, log);
  const r = await runGate({ names, checks: mod.CHECKS, out, app, gateApp, log, expectFail: argv.includes('--expect-fail'), expectWhy,
    deps: { sim, ui: d => new Ui(sim, d, log, mod.LAYOUT), crashes: since => crashReports(since, ids.process), crashSummary, ocr, pdftext } });
  console.log(r.summary);
  process.exit(r.exit);
}
main().catch(e => { console.log(`NAMED STOP [GATE_CRASHED] ${(e as Error).stack}`); process.exit(2); });
