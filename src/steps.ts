// Copied from: approvalprep apps/mobile/scripts/device-gate/checks.ts @ bf376501 (its generic helpers: fail, see,
// miss, want, absent, waitScreen, titled, readScreen, waitLines, closeSheet, dismissRating). Changed: none in what
// they do; the app's own words (its share-sheet "Opening PDF…") stay in its checks.ts.
// THE DEVICE GATE's steps for an app's checks.ts. Two kinds of not-seen:
//   - a stop (fail, see, waitScreen, titled): the next step needs it (the screen it is on, the button it taps);
//   - a miss (miss, want, absent): noted in ctx.misses, the walk goes on, and the check fails at its end with every
//     miss (gate.ts attempt), so one run reports all of them.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppFail, run, TestError } from './sim';
import { find, norm, type El, type Match } from './ui';
import type { Ctx } from './types';

export const fail = (why: string): never => { throw new AppFail(why); };
/** The first words on screen, for a failure's reason. */
export const words = (els: El[]) => els.map(e => e.text).filter(Boolean).slice(0, 40).join(' | ').slice(0, 600);

/** A miss the walk can go on from: noted, and the check fails at its end with every miss. */
export function miss(c: Ctx, why: string) { c.misses.push(why); c.log(`miss: ${why}`); }
/** Scrolls to `m`; a miss when it is nowhere on the page. */
export function want(c: Ctx, m: Match, what: string): El | undefined {
  const e = c.ui.seek(m); if (!e) miss(c, `${what}: "${String(m)}" is not on the screen (it says: ${words(c.ui.tree())})`); return e;
}
/** A miss when anything on the page matches `m`. */
export function absent(c: Ctx, m: Match, what: string) { const e = c.ui.anywhere(m); if (e) miss(c, `${what}: "${e.text.slice(0, 120)}" is on the screen`); }
/** Scrolls to `m`; a stop (AppFail) when it is nowhere on the page. */
export function see(c: Ctx, m: Match, what: string): El { return c.ui.seek(m) ?? fail(`${what}: "${String(m)}" is not on the screen (it says: ${words(c.ui.tree())})`); }
/** Waits for `m` on screen; a stop when it never shows. Counts as one step seen. */
export function waitScreen(c: Ctx, m: Match, what: string, ms = 30_000): El {
  const e = c.ui.waitFor(els => find(els, m), ms, what, false);
  if (!e) fail(`${what}: "${String(m)}" never showed (the screen says: ${words(c.ui.tree())})`);
  c.ui.steps++; return e!;
}
/** The screen a link opened, by its own heading, so a check never reads the screen the last link left behind. */
export function titled(c: Ctx, name: string, what: string) {
  const w = norm(name).toLowerCase();
  if (!c.ui.waitFor(els => els.find(e => e.type === 'Heading' && e.text.toLowerCase() === w), 30_000, what, false)) fail(`${what}: no screen titled "${name}" (the screen says: ${words(c.ui.tree())})`);
  c.ui.steps++;
}

// ── Other processes' views (system sheets), read with OCR (src/ocr.swift) ─────────────────────────────────────────
export interface Line { x: number; y: number; w: number; h: number; text: string }
/** OCR of the screen now: each line with its box in points. Saved as <work>/<name>.png and <name>.ocr.txt. */
export function readScreen(c: Ctx, name: string): Line[] {
  const png = join(c.work, `${name}.png`); c.sim.screenshot(png);
  if (!existsSync(png)) throw new TestError('the Simulator gave no screenshot');
  const r = run(c.ocr, ['--boxes', png], { timeout: 60_000 });
  if (r.status !== 0) throw new TestError(`OCR could not read the screen: ${r.err.slice(0, 200)}`);
  const root = c.ui.tree()[0]?.box ?? { x1: 0, y1: 0, x2: 402, y2: 874 }, W = root.x2 - root.x1, H = root.y2 - root.y1;
  const lines = ocrLines(r.out, W, H);
  writeFileSync(join(c.work, `${name}.ocr.txt`), lines.map(l => `${Math.round(l.x)},${Math.round(l.y)}\t${l.text}`).join('\n'));
  return lines;
}
/** ocr.swift --boxes output ("x y w h<TAB>text", fractions of the screen) in points. */
export function ocrLines(out: string, W: number, H: number): Line[] {
  return out.split('\n').filter(Boolean).map(l => { const [b, text = ''] = l.split('\t'); const [x, y, w, h] = b!.split(' ').map(Number) as [number, number, number, number]; return { x: x * W, y: y * H, w: w * W, h: h * H, text: norm(text) }; });
}
/** Reads the screen by OCR until `ok`; undefined after `ms`. Counts as one step seen. */
export function waitLines(c: Ctx, name: string, ok: (lines: Line[]) => boolean, ms: number): Line[] | undefined {
  const end = Date.now() + ms; let n = 0;
  for (;;) { const lines = readScreen(c, `${name}-${++n}`); if (ok(lines)) { c.ui.steps++; return lines; } if (Date.now() > end) return undefined; }
}
/** iOS's share sheet's own actions (never an app's buttons). */
export const SHARE_ACTIONS = /^(Copy|Save to Files|AirDrop|Messages|Mail|Markup|Notes|Reminders|Freeform|Options|Print|Add to Shared Album|Assign to Contact)$/;
/** iOS's print sheet's own words. */
export const PRINT_SHEET = /^(Printer|Print Options|Options|Copies|Select Printer|No Printer Selected|Range|Paper Size|Layout)$/;
/** How many different lines match `re`. */
export const distinct = (lines: Line[], re: RegExp) => new Set(lines.filter(l => re.test(l.text)).map(l => l.text)).size;
/** Closes a system sheet: Cancel/Close/Done by OCR, else a fast drag down from its top half; a TestError if it stays. */
export function closeSheet(c: Ctx, name: string, re: RegExp) {
  const root = c.ui.tree()[0]?.box ?? { x1: 0, y1: 0, x2: 402, y2: 874 }, H = root.y2 - root.y1, x = Math.round((root.x2 - root.x1) / 2);
  for (let k = 0; k < 3; k++) {
    const lines = readScreen(c, `${name}-close-${k}`);
    if (distinct(lines, re) === 0) return;
    const cancel = lines.find(l => /^(Cancel|Close|Done)$/.test(l.text));
    if (cancel) c.ui.touchPoint(Math.round(cancel.x + cancel.w / 2), Math.round(cancel.y + cancel.h / 2), `${name}-cancel`);
    else c.ui.swipeRaw(x, H * 0.45, H * 0.97, 0.4);
  }
  if (distinct(readScreen(c, `${name}-closed`), re) > 0) throw new TestError(`the ${name} sheet would not close`);
}
/** iOS's own rating prompt (SKStoreReviewController) can follow a save: "Not Now" if it shows within 4 s. */
export function dismissRating(c: Ctx) {
  const lines = waitLines(c, 'rating', l => l.some(x => x.text === 'Not Now'), 4_000);
  const nn = lines?.find(l => l.text === 'Not Now');
  if (nn) c.ui.touchPoint(Math.round(nn.x + nn.w / 2), Math.round(nn.y + nn.h / 2), 'rating-not-now');
}
/** A PDF's text (src/pdftext.swift: "PAGES n" then each page's text). A file that is not a PDF is null; a reader that
 *  fails is a TestError. */
export function pdfText(c: Ctx, file: string): string | null {
  if (readFileSync(file).subarray(0, 4).toString() !== '%PDF') return null;
  const r = run(c.pdftext, [file]);
  if (r.status !== 0) throw new TestError(`pdftext could not read the PDF: ${r.err.slice(0, 200)}`);
  return r.out;
}
