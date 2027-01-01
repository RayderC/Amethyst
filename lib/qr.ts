// A small QR code maker for the authenticator setup, so the secret never leaves this server.
// Text as bytes, error correction level L, versions 1 to 10 (up to 271 characters).

const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ECC = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

/** Multiplies in GF(256) with QR's polynomial. */
function mul(a: number, b: number): number {
  let r = 0;
  for (let i = 7; i >= 0; i--) r = ((r << 1) ^ ((r >>> 7) * 0x11d)) ^ (((b >>> i) & 1) * a);
  return r;
}

function errorBytes(data: number[], n: number): number[] {
  const gen = [...Array(n - 1).fill(0), 1];
  let root = 1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) gen[j] = mul(gen[j], root) ^ (gen[j + 1] ?? 0);
    root = mul(root, 2);
  }
  const rem: number[] = Array(n).fill(0);
  for (const b of data) {
    const f = b ^ rem.shift()!;
    rem.push(0);
    gen.forEach((g, i) => { rem[i] ^= mul(g, f); });
  }
  return rem;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a pattern is to scan: long runs, solid squares, shapes that look like the corners, too much of one color. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let p = 0, dark = 0;
  for (const lines of [m, m[0].map((_, x) => m.map(r => r[x]))]) {
    for (const line of lines) {
      const s = line.map(Number).join("");
      for (const run of s.match(/0{5,}|1{5,}/g) ?? []) p += run.length - 2;
      for (let i = 0; i + 11 <= n; i++) { const w = s.slice(i, i + 11); if (w === "10111010000" || w === "00001011101") p += 40; }
    }
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (m[y][x]) dark++;
    if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

/** The code as rows of squares, true for dark. Needs a light border of 4 squares around it. */
export function qr(text: string, forceMask?: number): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const room = (v: number) => TOTAL[v] - ECC[v] * BLOCKS[v];
  const v = TOTAL.findIndex((_, i) => i > 0 && bytes.length * 8 + 4 + (i < 10 ? 8 : 16) <= room(i) * 8);
  if (v < 0) throw new Error("Too long for a QR code");

  // The data: mode, length, bytes, then padding.
  let bits = `0100${bytes.length.toString(2).padStart(v < 10 ? 8 : 16, "0")}${bytes.map(b => b.toString(2).padStart(8, "0")).join("")}`;
  bits += "0".repeat(Math.min(4, room(v) * 8 - bits.length));
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  const data = bits.match(/.{8}/g)!.map(b => parseInt(b, 2));
  for (let pad = 0xec; data.length < room(v); pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into blocks (the later ones one byte longer), and weave them together.
  const nb = BLOCKS[v], short = Math.floor(data.length / nb), firstLong = nb - (data.length % nb);
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < nb; i++) { const len = short + (i >= firstLong ? 1 : 0); blocks.push(data.slice(at, at + len)); at += len; }
  const ecc = blocks.map(b => errorBytes(b, ECC[v]));
  const words: number[] = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.length) words.push(b[i]);
  for (let i = 0; i < ECC[v]; i++) for (const e of ecc) words.push(e[i]);

  const n = 17 + 4 * v;
  const m: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));
  const fixed: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));
  const set = (x: number, y: number, on: boolean) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = on; fixed[y][x] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  }
  const al = ALIGN[v], last = al.length - 1;
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const info = (v << 12) | rem;
    for (let i = 0; i < 18; i++) { const on = ((info >>> i) & 1) === 1, a = n - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, on); set(b, a, on); }
  }
  const format = (mask: number) => {
    const d = (1 << 3) | mask; // level L is 01
    let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((d << 10) | rem) ^ 0x5412, on = (i: number) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, on(i));
    set(8, 7, on(6)); set(8, 8, on(7)); set(7, 8, on(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, on(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, on(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, on(i));
    set(8, n - 8, true);
  };
  format(0);

  // The data zigzags up and down in columns two wide, from the right.
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - i : i;
      if (!fixed[y][x] && k < words.length * 8) { m[y][x] = ((words[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
    }
  }
  const flip = (mask: number) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x]; };
  let best = forceMask ?? 0, least = Infinity;
  if (forceMask === undefined) for (let i = 0; i < 8; i++) {
    flip(i); format(i);
    const p = penalty(m);
    if (p < least) { least = p; best = i; }
    flip(i);
  }
  flip(best); format(best);
  return m;
}

/** As an SVG path, one unit per square. */
export const qrPath = (m: boolean[][]) => m.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
