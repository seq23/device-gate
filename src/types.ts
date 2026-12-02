// What an app's checks.ts gives the gate, and what the gate gives each check.
import type { Sim } from './sim';
import type { Layout, Ui } from './ui';

export type Result = 'pass' | 'fail' | 'not-run';
export interface Attempt { result: Result; why: string }

export interface Ctx { sim: Sim; ui: Ui; app: string;
  /** The store (clean) build path (alias for `app`). */
  storeApp: string;
  /** The gate (second) build path when the workflow builds two apps; otherwise equals `app`. */
  gateApp: string;
  work: string; log: (s: string) => void;
  /** The compiled helpers (src/ocr.swift: Vision OCR of the screen; src/pdftext.swift: a PDF's text). */
  ocr: string; pdftext: string;
  /** Expectations missed on a screen the walk could go on from (her rule 28 Nov 2026: get every error in one go).
   *  The check walks on and fails at its end with all of them (gate.ts attempt). */
  misses: string[] }
/** min: the fewest taps, typed boxes and things seen a real walk of the journey takes (Rule 0: fewer = not walked). */
export interface Check { min: number; run(ctx: Ctx): string }

/** An app's checks.ts module: CHECKS (required) and LAYOUT (its tab bar and header words, optional). */
export interface ChecksModule { CHECKS: Record<string, Check>; LAYOUT?: Layout }
