// A stand-in for the `axe` CLI on a starved GitHub Mac runner, for test/keyboard.test.ts. State lives in
// $FAKE_AXE_STATE. iOS's system gesture gate holds a tap near the screen's side edge (the end-typing tap lands 6 pt
// in) until the next touch or its timeout (`holdReads` screen reads); a tap sent while one is held releases the held
// one and is itself lost (aplayer-mode gate run 48738939329: two taps delivered 7 ms apart, "Failed to receive
// system gesture state notification before next touch", the second press never fired). Other taps land at once.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_AXE_STATE;
const st = JSON.parse(readFileSync(file, 'utf8'));
const [cmd, ...rest] = process.argv.slice(2);
const arg = (name) => Number(rest[rest.indexOf(name) + 1]);
const BUTTON = { x: 20, y: 253, width: 362, height: 52 };
const FIELD = { x: 22, y: 190, width: 358, height: 48 };
const inside = (t, b) => t.x >= b.x && t.x <= b.x + b.width && t.y >= b.y && t.y <= b.y + b.height;

function deliver(t) {
  st.delivered.push(t);
  if (inside(t, BUTTON) && st.screen === 'email') st.screen = 'code';
  else if (st.keyboard === 'visible' && !inside(t, FIELD)) st.keyboard = 'hidden'; // a margin tap blurs the box
}

if (cmd === 'describe-ui') {
  if (st.held && ++st.held.reads >= st.holdReads) { deliver(st.held); st.held = null; }
  const kbY = st.keyboard === 'visible' || st.keyboard === 'stuck' ? 600 : 952; // a closed keyboard sits below the screen
  const children = st.screen === 'email'
    ? [
        { type: 'TextField', AXLabel: 'Email address', AXValue: st.value, frame: FIELD },
        { type: 'Button', AXLabel: 'Email me a 6-digit code', frame: BUTTON },
      ]
    : [{ type: 'Button', AXLabel: 'Verify and continue', frame: { x: 20, y: 320, width: 362, height: 52 } }];
  children.push({ type: 'Group', AXUniqueId: 'inputView', frame: { x: 0, y: kbY, width: 402, height: 274 }, children: [
    { type: 'Button', AXLabel: 'q', frame: { x: 4, y: kbY + 7, width: 39, height: 54 } }] });
  process.stdout.write(JSON.stringify([{ type: 'Application', AXLabel: 'App', frame: { x: 0, y: 0, width: 402, height: 874 }, children }]));
} else if (cmd === 'tap') {
  const t = { x: arg('-x'), y: arg('-y'), reads: 0 };
  st.taps.push(t);
  if (st.held) { deliver(st.held); st.held = null; st.lost.push(t); }
  else if (st.holdReads > 0 && (t.x < 20 || t.x > 382)) st.held = t;
  else deliver(t);
} else if (cmd === 'type') {
  st.value += rest[0];
} else if (cmd === 'key-sequence') {
  st.value = '';
}
writeFileSync(file, JSON.stringify(st));
