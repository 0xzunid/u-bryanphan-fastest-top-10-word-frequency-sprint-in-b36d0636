// Fastest top-10 word frequency (Node 22, standard library only).
//
// One pass over the input Buffer. While scanning a word we compute its
// FNV-1a hash and, for the first three letters, a base-27 packed key.
// Words of up to three letters are counted in a direct array indexed by
// that packed key (27^3 slots, no probing, no compare). Longer words go
// into a custom open-addressing hash table whose slots are interleaved in
// one Uint32Array as [hash, startOffset, length, count]; equality is
// always verified against the actual bytes (native Buffer.compare for
// long words), so hash collisions can never merge distinct words.
// No string is allocated per occurrence: words are decoded only during
// top-10 selection, and only for candidates at or above the threshold.
//
// I/O contract: read the single /input/<id>.in file (or $MAKEFUN_INPUT_DIR)
// and write /output/<id>.out (or $MAKEFUN_OUTPUT_DIR). If there is no
// input file (the listing's sample check), read stdin and write stdout.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

let buf;
let outPath = null;
try {
  const names = readdirSync(inDir);
  let name = null;
  for (const n of names) if (n.endsWith('.in')) { name = n; break; }
  if (name === null && names.length) name = names[0];
  if (name !== null) {
    buf = readFileSync(inDir + '/' + name);
    outPath = outDir + '/' + (name.endsWith('.in') ? name.slice(0, -3) + '.out' : name + '.out');
  }
} catch { /* no input directory: fall through to stdin */ }
if (buf === undefined) buf = readFileSync(0);

const n = buf.length;

// Hash table sized from the input: distinct words are at most ~n/4, and
// the table doubles (rehashing from stored hashes) past 70% load.
let cap = 16384;
while (cap < n / 12 && cap < 262144) cap *= 2;
let mask = cap - 1;
let slots = new Uint32Array(cap * 4);
let usedList = new Int32Array(cap);
let usedN = 0;
let used = 0;

function grow() {
  const old = slots;
  cap *= 2;
  mask = cap - 1;
  slots = new Uint32Array(cap * 4);
  if (usedList.length < cap) usedList = new Int32Array(cap);
  usedN = 0;
  const wrap = mask * 4 + 3;
  for (let k = 0; k < old.length; k += 4) {
    const cnt = old[k + 3];
    if (cnt) {
      let p = (old[k] & mask) * 4;
      while (slots[p + 3]) p = (p + 4) & wrap;
      slots[p] = old[k];
      slots[p + 1] = old[k + 1];
      slots[p + 2] = old[k + 2];
      slots[p + 3] = cnt;
      usedList[usedN++] = p;
    }
  }
}

const direct = new Uint32Array(19683); // 27^3, words of <= 3 letters

let i = 0;
while (i < n) {
  let c = buf[i];
  if (c < 97 || c > 122) { i++; continue; }
  const st = i;
  let h = 2166136261;
  let pk = 0;
  let len0 = 0;
  while (i < n) {
    c = buf[i];
    if (c < 97 || c > 122) break;
    h = Math.imul(h ^ c, 16777619);
    if (len0 < 3) pk = pk * 27 + (c - 96);
    len0++;
    i++;
  }
  const len = i - st;
  if (len <= 3) { direct[pk]++; continue; }
  h >>>= 0;
  if (h === 0) h = 1;
  const wrap = mask * 4 + 3;
  let p = (h & mask) * 4;
  for (;;) {
    const cnt = slots[p + 3];
    if (cnt === 0) {
      slots[p] = h;
      slots[p + 1] = st;
      slots[p + 2] = len;
      slots[p + 3] = 1;
      usedList[usedN++] = p;
      if (++used > cap * 0.7) grow();
      break;
    }
    if (slots[p] === h && slots[p + 2] === len) {
      const s0 = slots[p + 1];
      let eq;
      if (len > 24) {
        eq = buf.compare(buf, s0, s0 + len, st, st + len) === 0;
      } else {
        eq = true;
        for (let k = 0; k < len; k++) {
          if (buf[s0 + k] !== buf[st + k]) { eq = false; break; }
        }
      }
      if (eq) { slots[p + 3] = cnt + 1; break; }
    }
    p = (p + 4) & wrap;
  }
}

// Top-10 selection: keep a small sorted list; most distinct words are
// rejected by one count comparison against the current 10th place.
const tw = [];
const tc = [];
function consider(w, cnt) {
  let pos = tw.length;
  while (pos > 0 && (tc[pos - 1] < cnt || (tc[pos - 1] === cnt && tw[pos - 1] > w))) pos--;
  tw.splice(pos, 0, w);
  tc.splice(pos, 0, cnt);
  if (tw.length > 10) { tw.pop(); tc.pop(); }
}

for (let u = 0; u < usedN; u++) {
  const k = usedList[u];
  const cnt = slots[k + 3];
  if (tc.length === 10 && cnt < tc[9]) continue;
  const st = slots[k + 1];
  const len = slots[k + 2];
  if (tc.length === 10 && cnt === tc[9]) {
    // Tie at 10th place: compare raw bytes against the incumbent before
    // decoding, so an all-tied field costs no string allocation per word.
    const w9 = tw[9];
    const m = len < w9.length ? len : w9.length;
    let cmp = 0;
    for (let j = 0; j < m; j++) {
      const d = buf[st + j] - w9.charCodeAt(j);
      if (d) { cmp = d; break; }
    }
    if (!cmp) cmp = len - w9.length;
    if (cmp > 0) continue;
  }
  consider(buf.toString('latin1', st, st + len), cnt);
}
for (let pk = 0; pk < 19683; pk++) {
  const cnt = direct[pk];
  if (!cnt) continue;
  if (tc.length === 10 && cnt < tc[9]) continue;
  let w = '';
  let v = pk;
  while (v > 0) { w = String.fromCharCode(96 + (v % 27)) + w; v = (v / 27) | 0; }
  if (tc.length === 10 && cnt === tc[9] && w > tw[9]) continue;
  consider(w, cnt);
}

let out = '';
for (let j = 0; j < tw.length; j++) out += tw[j] + ' ' + tc[j] + '\n';
if (outPath !== null) writeFileSync(outPath, out);
else process.stdout.write(out);
