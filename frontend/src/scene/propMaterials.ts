import * as THREE from 'three';
import { mulberry32 } from './materials';

/**
 * Procedural Canvas2D textures + materials for the heirloom props: oxblood
 * leather, Persian rugs, an antique globe, the rotunda marquetry compass
 * rose, leaded clerestory glass, painted perimeter book rows and the dome
 * coffers. Everything is generated lazily and owned by PropMaterials.
 */

type Ctx = CanvasRenderingContext2D;

function canvas2d(w: number, h = w): { canvas: HTMLCanvasElement; ctx: Ctx } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  return { canvas, ctx };
}

function tex(canvas: HTMLCanvasElement, srgb = true, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = 8;
  return t;
}

// --- tiny 3D value noise (seamless on a sphere) ----------------------------

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 144665) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = smooth(x - xi), yf = smooth(y - yi), zf = smooth(z - zi);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf,
  );
}

function fbm3(x: number, y: number, z: number, seed: number, oct = 5): number {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x * f, y * f, z * f, seed + i * 17);
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return s / n;
}

function speckle(ctx: Ctx, w: number, h: number, n: number, seed: number, light: string, dark: string): void {
  const rand = mulberry32(seed);
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = rand() > 0.5 ? light : dark;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 1.6, 1 + rand() * 1.6);
  }
}

// ---------------------------------------------------------------------------
// Oxblood leather — left half tufted (chairs), right half tooled blotter.
// ---------------------------------------------------------------------------

function drawLeather(ctx: Ctx, bump: boolean): void {
  const W = 1024, H = 512;
  ctx.fillStyle = bump ? '#808080' : '#4a1614';
  ctx.fillRect(0, 0, W, H);
  // Tufted half: diamond lattice with deep buttons and radiating creases.
  const cell = 64;
  for (let r = -1; r <= H / (cell / 2) + 1; r++) {
    for (let c = -1; c <= 512 / cell + 1; c++) {
      const x = c * cell + (r % 2 ? cell / 2 : 0);
      const y = r * (cell / 2);
      const g = ctx.createRadialGradient(x, y, 2, x, y, cell * 0.62);
      if (bump) {
        g.addColorStop(0, '#202020');
        g.addColorStop(0.25, '#707070');
        g.addColorStop(1, '#a8a8a8');
      } else {
        g.addColorStop(0, '#1e0605');
        g.addColorStop(0.22, '#3d1210');
        g.addColorStop(0.75, '#5a1d1a');
        g.addColorStop(1, '#4a1614');
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, 512, H);
      ctx.clip();
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x, y - cell / 2);
      ctx.lineTo(x + cell / 2, y);
      ctx.lineTo(x, y + cell / 2);
      ctx.lineTo(x - cell / 2, y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = bump ? 'rgba(30,30,30,0.7)' : 'rgba(18,4,3,0.75)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = bump ? '#101010' : '#1a0504';
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  // Blotter half: smooth green satin with gold tooled double border.
  const bx = 512;
  const grad = ctx.createLinearGradient(bx, 0, W, H);
  if (bump) {
    grad.addColorStop(0, '#848484');
    grad.addColorStop(1, '#7c7c7c');
  } else {
    // Deep bottle-green desk leather: a cool accent against the mahogany and oxblood.
    grad.addColorStop(0, '#22432f');
    grad.addColorStop(0.5, '#1b3626');
    grad.addColorStop(1, '#142a1d');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(bx, 0, 512, H);
  if (!bump) {
    ctx.strokeStyle = '#b8924a';
    ctx.lineWidth = 4;
    ctx.strokeRect(bx + 22, 22, 468, H - 44);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx + 34, 34, 444, H - 68);
    // Corner fleurons.
    ctx.fillStyle = '#b8924a';
    for (const [cx, cy] of [[bx + 34, 34], [bx + 478, 34], [bx + 34, H - 34], [bx + 478, H - 34]]) {
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        ctx.ellipse(cx + Math.cos(a) * 7, cy + Math.sin(a) * 7, 6, 3, a, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = '#5a5a5a';
    ctx.lineWidth = 4;
    ctx.strokeRect(bx + 22, 22, 468, H - 44);
  }
  // Pebbled grain everywhere.
  speckle(ctx, W, H, 26000, 71, bump ? 'rgba(255,255,255,0.12)' : 'rgba(255,190,170,0.035)', bump ? 'rgba(0,0,0,0.14)' : 'rgba(0,0,0,0.06)');
}

// ---------------------------------------------------------------------------
// Persian rugs
// ---------------------------------------------------------------------------

const RUG = {
  oxblood: '#5a1d1a',
  oxDeep: '#45120f',
  verdigris: '#1f4542',
  verdiDeep: '#163331',
  gold: '#c8a258',
  cream: '#e6d8b8',
  navy: '#1d2438',
};

function lozenge(ctx: Ctx, x: number, y: number, rx: number, ry: number, fill: string, stroke?: string, lw = 3): void {
  ctx.beginPath();
  ctx.moveTo(x, y - ry);
  ctx.lineTo(x + rx, y);
  ctx.lineTo(x, y + ry);
  ctx.lineTo(x - rx, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

function star(ctx: Ctx, x: number, y: number, r0: number, r1: number, n: number, fill: string, rot = 0): void {
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = rot + (i / (n * 2)) * Math.PI * 2;
    const r = i % 2 ? r0 : r1;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function weaveOverlay(ctx: Ctx, w: number, h: number, seed: number): void {
  const rand = mulberry32(seed);
  ctx.globalAlpha = 0.06;
  for (let y = 0; y < h; y += 2) {
    ctx.fillStyle = rand() > 0.5 ? '#000' : '#fff';
    ctx.fillRect(0, y, w, 1);
  }
  ctx.globalAlpha = 1;
  speckle(ctx, w, h, 16000, seed + 1, 'rgba(255,240,220,0.05)', 'rgba(0,0,0,0.08)');
}

/** 1024×512 runner tile, seamless along U (length), borders along both long edges. */
function drawRunner(ctx: Ctx): void {
  const W = 1024, H = 512;
  ctx.fillStyle = RUG.oxblood;
  ctx.fillRect(0, 0, W, H);
  // Abrash: gentle hand-dyed tone bands across the length.
  const rand = mulberry32(808);
  for (let i = 0; i < 18; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(90,20,18,0.25)' : 'rgba(60,12,10,0.25)';
    ctx.fillRect(0, 96 + rand() * 300, W, 4 + rand() * 18);
  }
  const border = 92;
  for (const top of [0, H - border]) {
    ctx.fillStyle = RUG.verdigris;
    ctx.fillRect(0, top, W, border);
    ctx.fillStyle = RUG.cream;
    ctx.fillRect(0, top + (top ? 0 : border - 8), W, 8);
    ctx.fillStyle = RUG.gold;
    ctx.fillRect(0, top + (top ? border - 10 : 2), W, 6);
    // Repeating boteh/rosette motif — period 64 px divides 1024 → seamless.
    for (let x = 32; x < W + 64; x += 64) {
      const cy = top + border / 2;
      lozenge(ctx, x, cy, 22, 26, RUG.oxDeep, RUG.gold, 2.5);
      star(ctx, x, cy, 5, 11, 8, RUG.cream);
      ctx.fillStyle = RUG.gold;
      ctx.beginPath();
      ctx.arc(x + 32, cy, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Field: two medallions per tile + small guls between (period 256 / 512).
  for (let x = 256; x < W + 512; x += 512) {
    lozenge(ctx, x, H / 2, 150, 118, RUG.verdigris, RUG.gold, 6);
    lozenge(ctx, x, H / 2, 112, 86, RUG.navy, RUG.cream, 3);
    lozenge(ctx, x, H / 2, 70, 54, RUG.oxDeep, RUG.gold, 3);
    star(ctx, x, H / 2, 16, 38, 8, RUG.gold, Math.PI / 8);
    star(ctx, x, H / 2, 6, 14, 8, RUG.cream);
    for (const sx of [-1, 1]) {
      lozenge(ctx, x + sx * 150, H / 2, 16, 34, RUG.gold);
    }
  }
  for (let x = 0; x < W + 1; x += 512) {
    for (const dy of [-1, 1]) {
      const cy = H / 2 + dy * 108;
      star(ctx, x, cy, 9, 22, 6, RUG.verdigris);
      star(ctx, x, cy, 4, 9, 6, RUG.gold);
    }
    lozenge(ctx, x, H / 2, 42, 42, RUG.verdiDeep, RUG.gold, 3);
    star(ctx, x, H / 2, 6, 16, 4, RUG.cream, Math.PI / 4);
  }
  weaveOverlay(ctx, W, H, 909);
}

/** 1024² circular medallion rug for the rotunda centrepiece. */
function drawMedallionRug(ctx: Ctx): void {
  const S = 1024, c = S / 2;
  ctx.fillStyle = RUG.oxblood;
  ctx.fillRect(0, 0, S, S);
  const ring = (r0: number, r1: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(c, c, r1, 0, Math.PI * 2);
    ctx.arc(c, c, r0, 0, Math.PI * 2, true);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  ring(430, 512, RUG.verdigris);
  ring(500, 506, RUG.gold);
  ring(422, 430, RUG.cream);
  ring(436, 441, RUG.gold);
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const x = c + Math.cos(a) * 468, y = c + Math.sin(a) * 468;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    lozenge(ctx, 0, 0, 18, 24, RUG.oxDeep, RUG.gold, 2);
    star(ctx, 0, 0, 4, 9, 6, RUG.cream);
    ctx.restore();
  }
  // Field rays.
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(a);
    lozenge(ctx, 0, -300, 30, 80, i % 2 ? RUG.navy : RUG.verdiDeep, RUG.gold, 3);
    star(ctx, 0, -300, 5, 12, 6, RUG.cream);
    ctx.restore();
  }
  // Central medallion.
  star(ctx, c, c, 150, 220, 16, RUG.verdigris);
  ring(0, 165, RUG.gold);
  star(ctx, c, c, 110, 160, 16, RUG.navy, Math.PI / 16);
  star(ctx, c, c, 60, 104, 8, RUG.oxDeep);
  star(ctx, c, c, 26, 58, 8, RUG.gold, Math.PI / 8);
  star(ctx, c, c, 10, 22, 8, RUG.cream);
  weaveOverlay(ctx, S, S, 919);
}

function drawWeaveBump(ctx: Ctx): void {
  const S = 128;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, S, S);
  const cell = 8;
  for (let y = 0; y < S; y += cell) {
    for (let x = 0; x < S; x += cell) {
      const over = ((x + y) / cell) % 2 === 0;
      const g = over ? ctx.createLinearGradient(x, y, x + cell, y) : ctx.createLinearGradient(x, y, x, y + cell);
      g.addColorStop(0, '#5a5a5a');
      g.addColorStop(0.5, '#b0b0b0');
      g.addColorStop(1, '#5a5a5a');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, cell, cell);
    }
  }
}

// ---------------------------------------------------------------------------
// Antique terrestrial globe (equirectangular, seamless via 3D noise)
// ---------------------------------------------------------------------------

function drawGlobe(ctx: Ctx): void {
  const W = 1024, H = 512;
  const img = ctx.createImageData(W, H);
  const d = img.data;
  const land = new Uint8Array(W * H);
  const field = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const lat = (0.5 - y / H) * Math.PI;
    const cl = Math.cos(lat), sl = Math.sin(lat);
    for (let x = 0; x < W; x++) {
      const lon = (x / W) * Math.PI * 2;
      const px = cl * Math.cos(lon), py = sl, pz = cl * Math.sin(lon);
      const n = fbm3(px * 1.7 + 4, py * 1.7 + 4, pz * 1.7 + 4, 4242, 5);
      const i = y * W + x;
      field[i] = n;
      land[i] = n > 0.53 ? 1 : 0;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const n = field[i];
      let r: number, g: number, b: number;
      if (land[i]) {
        const t = Math.min(1, (n - 0.53) * 6);
        r = 176 - t * 50; g = 138 - t * 46; b = 90 - t * 36;
        // Engraved hatching on high ground.
        if (t > 0.45 && (x + y) % 5 === 0) { r -= 26; g -= 22; b -= 16; }
      } else {
        r = 232; g = 217; b = 181;
        const depth = 0.53 - n;
        r -= depth * 60; g -= depth * 50; b -= depth * 30;
        // Concentric coastal swash lines.
        if (Math.abs(depth - 0.025) < 0.0035 || Math.abs(depth - 0.06) < 0.003) { r -= 34; g -= 30; b -= 24; }
      }
      const left = land[y * W + ((x + W - 1) % W)], right = land[y * W + ((x + 1) % W)];
      const up = y > 0 ? land[i - W] : land[i], down = y < H - 1 ? land[i + W] : land[i];
      if (land[i] && (!left || !right || !up || !down)) { r = 74; g = 48; b = 28; }
      const k = i * 4;
      d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // Age staining.
  const rand = mulberry32(31);
  for (let i = 0; i < 26; i++) {
    const x = rand() * W, y = rand() * H, r = 20 + rand() * 70;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(120,80,30,0.12)');
    g.addColorStop(1, 'rgba(120,80,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Graticule.
  ctx.strokeStyle = 'rgba(80,52,30,0.55)';
  ctx.lineWidth = 1;
  for (let lon = 0; lon < 360; lon += 15) {
    const x = (lon / 360) * W;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = (0.5 - lat / 180) * H;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  // Equator, tropics, ecliptic.
  ctx.strokeStyle = 'rgba(120,30,20,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, H / 2);
  ctx.lineTo(W, H / 2);
  ctx.stroke();
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = 1.4;
  for (const lat of [23.44, -23.44]) {
    const y = (0.5 - lat / 180) * H;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.beginPath();
  for (let x = 0; x <= W; x += 4) {
    const y = H / 2 - Math.sin((x / W) * Math.PI * 2) * (23.44 / 180) * H;
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  // Rhumb-line compass roses on the oceans.
  for (const [cx, cy] of [[180, 300], [620, 210], [880, 340]]) {
    ctx.strokeStyle = 'rgba(90,60,30,0.32)';
    ctx.lineWidth = 0.8;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * 140, cy + Math.sin(a) * 140);
      ctx.stroke();
    }
    star(ctx, cx, cy, 4, 16, 8, 'rgba(110,40,24,0.8)');
  }
  // Cartouche.
  ctx.fillStyle = 'rgba(236,222,190,0.9)';
  ctx.strokeStyle = '#5c3b1e';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(400, 400, 78, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#4a2c14';
  ctx.font = 'italic 600 20px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Orbis Terrarum', 400, 395);
  ctx.font = '12px Georgia, serif';
  ctx.fillText('MDCCLXXX', 400, 414);
}

// ---------------------------------------------------------------------------
// Rotunda marquetry: compass rose + zodiac ring (colour + metalness passes)
// ---------------------------------------------------------------------------

const ZODIAC = ['ARIES', 'TAURUS', 'GEMINI', 'CANCER', 'LEO', 'VIRGO', 'LIBRA', 'SCORPIO', 'SAGITTARIUS', 'CAPRICORN', 'AQUARIUS', 'PISCES'];

function drawCompassRose(ctx: Ctx, metalPass: boolean): void {
  const S = 1024, c = S / 2, R = 508;
  const P = metalPass
    ? { maple: '#000', mapleLt: '#000', walnut: '#000', walnutDk: '#000', brass: '#fff', ebony: '#000' }
    : { maple: '#c9a774', mapleLt: '#dcc08e', walnut: '#4a2f1c', walnutDk: '#2e1b0f', brass: '#c49a4c', ebony: '#1b120b' };
  ctx.fillStyle = P.maple;
  ctx.fillRect(0, 0, S, S);
  if (!metalPass) {
    const rand = mulberry32(512);
    ctx.globalAlpha = 0.09;
    for (let i = 0; i < 220; i++) {
      ctx.strokeStyle = rand() > 0.5 ? '#8a6a40' : '#f0d8a8';
      ctx.lineWidth = 0.8 + rand() * 1.6;
      const y = rand() * S;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(S * 0.3, y + (rand() - 0.5) * 14, S * 0.7, y + (rand() - 0.5) * 14, S, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  const disc = (r: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const circle = (r: number, stroke: string, lw: number) => {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  };
  // Outer walnut band with brass stringing.
  disc(R, P.walnut);
  disc(R - 26, P.maple);
  circle(R - 4, P.brass, 4);
  circle(R - 26, P.brass, 3);
  // Zodiac ring: alternating walnut / maple sectors.
  const z0 = R * 0.74, z1 = R * 0.9;
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const a1 = ((i + 1) / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.arc(c, c, z1, a0, a1);
    ctx.arc(c, c, z0, a1, a0, true);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? P.walnut : P.mapleLt;
    ctx.fill();
    ctx.strokeStyle = P.brass;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a0) * z0, c + Math.sin(a0) * z0);
    ctx.lineTo(c + Math.cos(a0) * z1, c + Math.sin(a0) * z1);
    ctx.stroke();
    // Sign name set along the arc.
    const am = (a0 + a1) / 2;
    ctx.save();
    ctx.translate(c + Math.cos(am) * (z0 + z1) / 2, c + Math.sin(am) * (z0 + z1) / 2);
    ctx.rotate(am + Math.PI / 2);
    ctx.fillStyle = metalPass ? '#fff' : i % 2 ? '#d6b06a' : '#5a3a1c';
    ctx.font = '600 22px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ZODIAC[i], 0, 0);
    ctx.restore();
  }
  circle(z0, P.brass, 4);
  circle(z1, P.brass, 4);
  // Degree ticks.
  for (let i = 0; i < 360; i += 5) {
    const a = (i / 360) * Math.PI * 2;
    const r0 = i % 30 === 0 ? z1 + 4 : z1 + 8;
    ctx.strokeStyle = P.brass;
    ctx.lineWidth = i % 30 === 0 ? 3 : 1.5;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
    ctx.lineTo(c + Math.cos(a) * (R - 30), c + Math.sin(a) * (R - 30));
    ctx.stroke();
  }
  // Sunburst rays.
  for (let i = 0; i < 64; i++) {
    const a0 = (i / 64) * Math.PI * 2;
    const a1 = ((i + 1) / 64) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, z0 - 6, a0, a1);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? P.maple : P.mapleLt;
    ctx.fill();
  }
  circle(z0 - 6, P.walnutDk, 6);
  // 16-point compass star, each point split light / dark.
  const point = (a: number, len: number, half: number, light: string, dark: string) => {
    const tip = [c + Math.cos(a) * len, c + Math.sin(a) * len];
    const l = [c + Math.cos(a - Math.PI / 2) * half, c + Math.sin(a - Math.PI / 2) * half];
    const r = [c + Math.cos(a + Math.PI / 2) * half, c + Math.sin(a + Math.PI / 2) * half];
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(tip[0], tip[1]);
    ctx.lineTo(l[0], l[1]);
    ctx.closePath();
    ctx.fillStyle = light;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(tip[0], tip[1]);
    ctx.lineTo(r[0], r[1]);
    ctx.closePath();
    ctx.fillStyle = dark;
    ctx.fill();
  };
  for (let i = 0; i < 8; i++) point((i / 8) * Math.PI * 2 + Math.PI / 8 - Math.PI / 2, R * 0.36, 22, P.mapleLt, P.walnut);
  for (let i = 0; i < 4; i++) point((i / 4) * Math.PI * 2 + Math.PI / 4 - Math.PI / 2, R * 0.55, 40, P.maple, P.walnutDk);
  for (let i = 0; i < 4; i++) point((i / 4) * Math.PI * 2 - Math.PI / 2, R * 0.72, 56, P.brass, P.walnut);
  circle(R * 0.2, P.brass, 5);
  disc(R * 0.1, P.walnutDk);
  disc(R * 0.075, P.brass);
  // Cardinal initials in brass just inside the zodiac ring.
  ctx.fillStyle = metalPass ? '#fff' : '#e0bd70';
  ctx.font = 'bold 40px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labels = ['N', 'E', 'S', 'W'];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 - Math.PI / 2 + 0.14;
    ctx.fillText(labels[i], c + Math.cos(a) * (z0 - 36), c + Math.sin(a) * (z0 - 36));
  }
}

// ---------------------------------------------------------------------------
// Leaded clerestory glass (whole arched window in one tile)
// ---------------------------------------------------------------------------

function drawLeadedGlass(ctx: Ctx): void {
  const W = 512, H = 768;
  const rand = mulberry32(64);
  // Sky gradient luminance (brighter toward the top of the window).
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#fffaf0');
  g.addColorStop(0.55, '#f1e6cf');
  g.addColorStop(1, '#d9ccb2');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Diamond quarrels with gentle per-pane tint variation.
  const qw = 64, qh = 96;
  for (let r = -1; r < H / (qh / 2) + 1; r++) {
    for (let c = -1; c < W / qw + 1; c++) {
      const x = c * qw + (r % 2 ? qw / 2 : 0);
      const y = r * (qh / 2);
      const t = rand();
      const tint = t > 0.92 ? 'rgba(200,160,80,0.28)' : t > 0.84 ? 'rgba(120,150,120,0.22)' : `rgba(255,255,255,${0.04 + rand() * 0.12})`;
      lozenge(ctx, x, y, qw / 2, qh / 2, tint, '#1c140c', 3);
    }
  }
  // Coloured border band + heavy outer lead.
  ctx.lineWidth = 26;
  ctx.strokeStyle = 'rgba(196,150,70,0.85)';
  ctx.strokeRect(13, 13, W - 26, H - 26);
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#1c140c';
  ctx.strokeRect(2, 2, W - 4, H - 4);
  ctx.strokeRect(28, 28, W - 56, H - 56);
  // Glazing bars: one mullion + one transom.
  ctx.fillStyle = '#20160d';
  ctx.fillRect(W / 2 - 7, 0, 14, H);
  ctx.fillRect(0, H * 0.36 - 7, W, 14);
}

// ---------------------------------------------------------------------------
// Perimeter wall book rows (two shelf rows per tile, seamless along U)
// ---------------------------------------------------------------------------

const VOLUME_COLORS = ['#5a1a1a', '#6b2020', '#1f3a26', '#24452d', '#1b2640', '#243052', '#8a6424', '#6b4a2a', '#3a2618', '#1a1512', '#4a1e2e'];

function drawBookRows(ctx: Ctx): void {
  const W = 1024, rowH = 256;
  const rand = mulberry32(2718);
  for (let row = 0; row < 2; row++) {
    const top = row * rowH;
    const bg = ctx.createLinearGradient(0, top, 0, top + rowH);
    bg.addColorStop(0, '#080503');
    bg.addColorStop(1, '#1a110a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, top, W, rowH);
    let x = 0;
    while (x < W) {
      let w = 16 + Math.floor(rand() * 22);
      if (W - x < 40) w = W - x;
      const h = 150 + Math.floor(rand() * 88);
      const y = top + rowH - 4 - h;
      const col = VOLUME_COLORS[Math.floor(rand() * VOLUME_COLORS.length)];
      ctx.fillStyle = col;
      ctx.fillRect(x, y, w, h);
      // Rounded spine shading.
      const sg = ctx.createLinearGradient(x, 0, x + w, 0);
      sg.addColorStop(0, 'rgba(0,0,0,0.55)');
      sg.addColorStop(0.35, 'rgba(255,230,200,0.10)');
      sg.addColorStop(0.6, 'rgba(0,0,0,0.0)');
      sg.addColorStop(1, 'rgba(0,0,0,0.6)');
      ctx.fillStyle = sg;
      ctx.fillRect(x, y, w, h);
      // Raised bands with gilt rules.
      const bands = 3 + Math.floor(rand() * 3);
      for (let b = 0; b < bands; b++) {
        const by = y + 14 + (b / (bands - 1 || 1)) * (h - 34);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(x + 1, by + 3, w - 2, 3);
        ctx.fillStyle = 'rgba(214,176,96,0.85)';
        ctx.fillRect(x + 1, by, w - 2, 2);
      }
      // Gilt title label.
      if (rand() > 0.3 && w > 18) {
        const ly = y + 24 + rand() * 20;
        ctx.fillStyle = rand() > 0.5 ? '#2a0f0c' : '#14100a';
        ctx.fillRect(x + 3, ly, w - 6, 26);
        ctx.fillStyle = 'rgba(214,176,96,0.9)';
        ctx.fillRect(x + 5, ly + 6, w - 10, 2);
        ctx.fillRect(x + 5, ly + 13, w - 12, 2);
        ctx.fillRect(x + 5, ly + 19, w - 14, 1);
      }
      // Gap between volumes.
      ctx.fillStyle = 'rgba(0,0,0,0.75)';
      ctx.fillRect(x + w - 1, y, 1, h);
      x += w;
    }
    // Shadow cast by the shelf above.
    const sh = ctx.createLinearGradient(0, top, 0, top + 70);
    sh.addColorStop(0, 'rgba(0,0,0,0.85)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sh;
    ctx.fillRect(0, top, W, 70);
  }
}

// ---------------------------------------------------------------------------
// Dome coffers (one column of five coffers, repeated around the dome)
// ---------------------------------------------------------------------------

function drawDomeCoffers(ctx: Ctx): void {
  const W = 256, H = 640, rows = 5;
  ctx.fillStyle = '#c4b293';
  ctx.fillRect(0, 0, W, H);
  speckle(ctx, W, H, 4000, 12, 'rgba(255,255,255,0.05)', 'rgba(0,0,0,0.05)');
  const ch = H / rows;
  for (let r = 0; r < rows; r++) {
    const y0 = r * ch;
    const rib = 22;
    const steps = ['#a8967a', '#8c7a60', '#6e5e48', '#54473a'];
    for (let s = 0; s < steps.length; s++) {
      const inset = rib + s * 14;
      ctx.fillStyle = steps[s];
      ctx.fillRect(inset, y0 + inset, W - inset * 2, ch - inset * 2);
      // Light from below: brighter lower lip on each step.
      ctx.fillStyle = 'rgba(255,240,210,0.16)';
      ctx.fillRect(inset, y0 + ch - inset - 4, W - inset * 2, 4);
    }
    // Gilt rosette.
    const cx = W / 2, cy = y0 + ch / 2;
    star(ctx, cx, cy, 10, 26, 8, '#c9a24a');
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#e2c27a';
    ctx.fill();
    // Gilt bead along the rib.
    ctx.strokeStyle = 'rgba(201,162,74,0.7)';
    ctx.lineWidth = 2;
    ctx.strokeRect(rib - 5, y0 + rib - 5, W - (rib - 5) * 2, ch - (rib - 5) * 2);
  }
}

// ---------------------------------------------------------------------------
// Material set
// ---------------------------------------------------------------------------

export type RugKind = 'runner' | 'medallion';

/** Lazily-built prop materials; dispose() frees every material & CanvasTexture created. */
export class PropMaterials {
  private owned: Array<{ dispose(): void }> = [];
  private cache = new Map<string, THREE.Material>();

  private memo<T extends THREE.Material>(key: string, make: () => T): T {
    let m = this.cache.get(key) as T | undefined;
    if (!m) {
      m = make();
      this.cache.set(key, m);
      this.owned.push(m);
    }
    return m;
  }

  private own<T extends { dispose(): void }>(t: T): T {
    this.owned.push(t);
    return t;
  }

  /** Oxblood leather — UV U∈[0,0.5] tufted upholstery, U∈[0.5,1] tooled blotter. */
  leather(): THREE.MeshStandardMaterial {
    return this.memo('leather', () => {
      const a = canvas2d(1024, 512);
      drawLeather(a.ctx, false);
      const b = canvas2d(1024, 512);
      drawLeather(b.ctx, true);
      return new THREE.MeshStandardMaterial({
        map: this.own(tex(a.canvas)),
        bumpMap: this.own(tex(b.canvas, false)),
        bumpScale: 1.2,
        roughness: 0.52,
        metalness: 0.0,
      });
    });
  }

  rug(kind: RugKind): THREE.MeshStandardMaterial {
    return this.memo(`rug:${kind}`, () => {
      const c = kind === 'runner' ? canvas2d(1024, 512) : canvas2d(1024, 1024);
      if (kind === 'runner') drawRunner(c.ctx);
      else drawMedallionRug(c.ctx);
      const map = this.own(tex(c.canvas));
      if (kind === 'medallion') {
        map.wrapS = THREE.ClampToEdgeWrapping;
        map.wrapT = THREE.ClampToEdgeWrapping;
      }
      const w = canvas2d(128);
      drawWeaveBump(w.ctx);
      const bump = this.own(tex(w.canvas, false));
      bump.repeat.set(kind === 'runner' ? 48 : 64, kind === 'runner' ? 24 : 64);
      return new THREE.MeshStandardMaterial({
        map,
        bumpMap: bump,
        bumpScale: 0.9,
        roughness: 0.96,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    });
  }

  globe(): THREE.MeshStandardMaterial {
    return this.memo('globe', () => {
      const c = canvas2d(1024, 512);
      drawGlobe(c.ctx);
      const map = this.own(tex(c.canvas));
      map.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshStandardMaterial({ map, roughness: 0.42, metalness: 0.0 });
    });
  }

  compassInlay(): THREE.MeshStandardMaterial {
    return this.memo('compass', () => {
      const a = canvas2d(1024);
      drawCompassRose(a.ctx, false);
      const b = canvas2d(1024);
      drawCompassRose(b.ctx, true);
      const map = this.own(tex(a.canvas, true, false));
      const metal = this.own(tex(b.canvas, false, false));
      return new THREE.MeshStandardMaterial({
        map,
        metalnessMap: metal,
        metalness: 0.9,
        roughness: 0.36,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
    });
  }

  /** Leaded window glass; emissive colour / intensity are driven per frame by the builder. */
  windowGlass(): THREE.MeshStandardMaterial {
    return this.memo('glass', () => {
      const c = canvas2d(512, 768);
      drawLeadedGlass(c.ctx);
      const map = this.own(tex(c.canvas, true, false));
      return new THREE.MeshStandardMaterial({
        color: '#3a3328',
        map,
        emissive: '#ffffff',
        emissiveMap: map,
        emissiveIntensity: 1,
        roughness: 0.2,
        metalness: 0.0,
      });
    });
  }

  bookRows(): THREE.MeshStandardMaterial {
    return this.memo('bookRows', () => {
      const c = canvas2d(1024, 512);
      drawBookRows(c.ctx);
      return new THREE.MeshStandardMaterial({ map: this.own(tex(c.canvas)), roughness: 0.78, metalness: 0.02 });
    });
  }

  /** Dome coffers; `repeatU` = coffer columns around the dome. Rendered from inside (BackSide). */
  domeCoffer(repeatU: number): THREE.MeshStandardMaterial {
    return this.memo('dome', () => {
      const c = canvas2d(256, 640);
      drawDomeCoffers(c.ctx);
      const map = this.own(tex(c.canvas));
      map.repeat.set(repeatU, 1);
      map.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshStandardMaterial({ map, roughness: 0.88, metalness: 0, side: THREE.BackSide });
    });
  }

  /** Track an externally created material / texture so dispose() frees it too. */
  adopt<T extends { dispose(): void }>(item: T): T {
    return this.own(item);
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.owned = [];
    this.cache.clear();
  }
}
