// Copied from: approvalprep apps/mobile/scripts/device-gate/result.mjs @ bf376501. Changed: the groups come from the
// app's groups.json (--groups), and a groups file with no group is a problem (Rule 0).
// THE DEVICE GATE's result (src/gate.ts, .github/workflows/gate.yml): joins the checks.tsv of each group that ran into
// result.json. A check whose group did not run, or whose group's file is missing or holds no row for it, is
// "not-run", and not-run is never a pass. Plain JavaScript with no dependency, so the merge job runs it with node alone.
// Usage: node result.mjs --groups <groups.json> <out result.json> <group>=<checks.tsv> ...  Only the named groups are
// judged (one group's job names its own; the merge job names all, so a group that uploaded nothing fails the run).
// Exit 1 when a named group's check is not "pass", or a named group's file is missing or empty.
import fs from 'node:fs';

/** The groups of a groups.json: every key not starting with "_" (those are notes). */
export function groupsOf(raw) { return Object.fromEntries(Object.entries(raw).filter(([g]) => !g.startsWith('_'))); }

/** files: { A: 'path/checks.tsv' | null, ... } → { checks, problems } */
export function join(groups, files, read = p => fs.readFileSync(p, 'utf8')) {
  const checks = {}; const problems = [];
  if (!Object.keys(groups).length) problems.push('groups.json holds no group');
  for (const [g, list] of Object.entries(groups)) {
    const rows = {};
    if (!(g in files)) { for (const c of list) checks[c] = { result: 'not-run', evidence: `group ${g} was not run here`, group: g }; continue; }
    const p = files[g];
    if (!p) problems.push(`group ${g}: no checks.tsv (did not run or uploaded nothing)`);
    else {
      let text = ''; try { text = read(p); } catch { problems.push(`group ${g}: ${p} unreadable`); }
      for (const l of text.split('\n').filter(Boolean)) { const [c, v, e] = l.split('\t'); if (list.includes(c)) rows[c] = { result: v, evidence: e, group: g }; }
      if (Object.keys(rows).length === 0) problems.push(`group ${g}: checks.tsv holds no row`);
    }
    for (const c of list) checks[c] = rows[c] ?? { result: 'not-run', evidence: `group ${g} never reached it`, group: g };
  }
  for (const g of Object.keys(files)) if (!(g in groups)) problems.push(`group ${g}: not in groups.json`);
  return { checks, problems };
}

/** The lines a run prints: only the checks of the groups it was given. */
export function lines({ checks, problems }, files) {
  const shown = Object.entries(checks).filter(([, r]) => r.group in files);
  return [...shown.map(([c, r]) => `${r.result.padEnd(7)} ${c}: ${r.evidence}`), ...problems.map(p => `problem ${p}`)];
}

/** True when the run passes: every check of a named group passed, at least one did, and no problem. */
export function passed({ checks, problems }, files) {
  const named = Object.values(checks).filter(r => r.group in files);
  return !problems.length && named.length > 0 && named.every(r => r.result === 'pass');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2), at = args.indexOf('--groups');
  if (at < 0 || !args[at + 1]) { console.log('NAMED STOP [GATE_USAGE] result.mjs --groups <groups.json> <out> <group>=<checks.tsv> ...'); process.exit(2); }
  const groups = groupsOf(JSON.parse(fs.readFileSync(args[at + 1], 'utf8')));
  const [out, ...pairs] = args.filter((_, i) => i !== at && i !== at + 1);
  const files = Object.fromEntries(pairs.map(s => { const i = s.indexOf('='); return [s.slice(0, i), fs.existsSync(s.slice(i + 1)) ? s.slice(i + 1) : null]; }));
  const { checks, problems } = join(groups, files);
  if (!pairs.length) problems.push('no group named');
  fs.writeFileSync(out, JSON.stringify({ commit: process.env.GITHUB_SHA ?? 'local', device: process.env.GATE_DEVICE, checks, problems }, null, 2));
  for (const l of lines({ checks, problems }, files)) console.log(l);
  process.exit(passed({ checks, problems }, files) ? 0 : 1);
}
