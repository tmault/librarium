import * as THREE from 'three';
import type { BookSummary } from '../types/library';
import { mulberry32 } from './materials';

/**
 * Client-generated typographic spine atlases.
 * One 2048×2048 Canvas2D atlas per batch of up to 256 books:
 * 32 columns × 8 rows of 64×256px cells. Each cell holds a 60×252px spine
 * design surrounded by a 2px bleed gutter (edge pixels replicated), and the
 * UVs are inset by half a texel, so mip filtering never pulls in a neighbour.
 */

export const SPINE_COLS = 32;
export const SPINE_ROWS = 8;
export const SPINE_TILE_W = 64;
export const SPINE_TILE_H = 256;
export const SPINE_BATCH = SPINE_COLS * SPINE_ROWS; // 256
const GUTTER = 2;
const ATLAS_W = SPINE_COLS * SPINE_TILE_W;
const ATLAS_H = SPINE_ROWS * SPINE_TILE_H;
const MAX_ANISOTROPY = 16;

export interface SpineTileUv {
  uOffset: number;
  vOffset: number;
  uScale: number;
  vScale: number;
}

export function spineTileUv(slot: number): SpineTileUv {
  const col = slot % SPINE_COLS;
  const row = Math.floor(slot / SPINE_COLS);
  const innerW = SPINE_TILE_W - GUTTER * 2;
  const innerH = SPINE_TILE_H - GUTTER * 2;
  // Canvas y grows downward; CanvasTexture flips Y so v = 1 − y / H.
  const left = col * SPINE_TILE_W + GUTTER + 0.5;
  const top = row * SPINE_TILE_H + GUTTER + 0.5;
  const bottom = row * SPINE_TILE_H + GUTTER + innerH - 0.5;
  return {
    uOffset: left / ATLAS_W,
    vOffset: 1 - bottom / ATLAS_H,
    uScale: (innerW - 1) / ATLAS_W,
    vScale: (bottom - top) / ATLAS_H,
  };
}

function lastName(authorSort: string, authors: string[]): string {
  if (authorSort && authorSort.includes(',')) return authorSort.split(',')[0].trim();
  if (authorSort) return authorSort.trim();
  const first = authors[0] ?? '';
  const parts = first.trim().split(/\s+/);
  return parts[parts.length - 1] ?? '';
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}

const _lumColor = new THREE.Color();
function luminance(css: string): number {
  _lumColor.set(css); // linear-sRGB components
  return 0.2126 * _lumColor.r + 0.7152 * _lumColor.g + 0.0722 * _lumColor.b;
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Preferred ink if it reads clearly on `bg`, else crisp ivory / near-black. */
function inkOn(bg: string, preferred?: string): string {
  if (preferred && contrast(preferred, bg) >= 4.5) return preferred;
  return luminance(bg) > 0.22 ? '#1b130b' : '#fbf5e8';
}

/** Draw a font at the largest size (≤ base) that fits, with ellipsis as last resort. */
function setFittedFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  style: string,
  basePx: number,
  minPx: number,
  family: string,
): string {
  let px = basePx;
  ctx.font = `${style} ${px}px ${family}`;
  while (px > minPx && ctx.measureText(text).width > maxWidth) {
    px -= 1;
    ctx.font = `${style} ${px}px ${family}`;
  }
  return fitText(ctx, text, maxWidth);
}

const SERIF = 'Georgia, "Times New Roman", serif';

/**
 * Draw one spine design (vertical book spine, title reads top→bottom).
 * `k` scales every pixel measurement relative to the 60px-wide atlas spine.
 * Deliberately free of high-frequency texture so it stays crisp from 2–4 m.
 */
function drawSpineTile(
  ctx: CanvasRenderingContext2D,
  book: BookSummary,
  x: number,
  y: number,
  w: number,
  h: number,
  k: number,
): void {
  const primary = book.color?.primary ?? '#5a4632';
  const secondary = book.color?.secondary ?? '#c9a227';
  const titleInk = inkOn(primary, book.color?.text);
  const foil = luminance(primary) > 0.35 ? '#4a3418' : '#d8b25a';
  const bandTop = y + h * 0.82;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Cloth + contrasting author band in the bottom 18%.
  ctx.fillStyle = primary;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = secondary;
  ctx.fillRect(x, bandTop, w, y + h - bandTop);

  // Crisp foil bands: head double-rule, and a rule capping the author band.
  ctx.fillStyle = foil;
  const ruleX = x + w * 0.1;
  const ruleW = w * 0.8;
  ctx.fillRect(ruleX, y + h * 0.034, ruleW, Math.max(2, 3 * k));
  ctx.fillRect(ruleX, y + h * 0.034 + 6 * k, ruleW, Math.max(1, 1.5 * k));
  ctx.fillRect(x, bandTop - 3 * k, w, Math.max(2, 2.5 * k));
  ctx.fillRect(ruleX, y + h - h * 0.03 - 2 * k, ruleW, Math.max(1, 1.5 * k));

  // Smooth rounded-spine shading (low-frequency only — no aliasing at distance).
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0.38)');
  grad.addColorStop(0.16, 'rgba(0,0,0,0.08)');
  grad.addColorStop(0.42, 'rgba(255,255,255,0.11)');
  grad.addColorStop(0.58, 'rgba(255,255,255,0.05)');
  grad.addColorStop(0.86, 'rgba(0,0,0,0.10)');
  grad.addColorStop(1, 'rgba(0,0,0,0.40)');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // Title: bold serif, rotated to read top → bottom, centred in its panel.
  const title = book.title || book.sortTitle || 'Untitled';
  const titleTop = y + h * 0.1;
  const titleLen = bandTop - 6 * k - titleTop;
  ctx.save();
  ctx.translate(x + w / 2, titleTop + titleLen / 2);
  ctx.rotate(Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = titleInk;
  const shown = setFittedFont(ctx, title, titleLen, '700', Math.round(30 * k), Math.round(22 * k), SERIF);
  ctx.fillText(shown, 0, k);
  ctx.restore();

  // Author: horizontal small caps in the contrasting band.
  const author = lastName(book.authorSort, book.authors).toUpperCase();
  if (author) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = inkOn(secondary);
    const shownAuthor = setFittedFont(ctx, author, w * 0.86, '700', Math.round(13 * k), Math.round(9 * k), SERIF);
    ctx.fillText(shownAuthor, x + w / 2, bandTop + (y + h - bandTop) / 2 - 1 * k);
  }
  ctx.restore();
}

/** Generate the typographic spine atlas for one batch (≤256 books). */
export function createSpineAtlas(books: BookSummary[]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  ctx.fillStyle = '#241a10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const iw = SPINE_TILE_W - GUTTER * 2;
  const ih = SPINE_TILE_H - GUTTER * 2;
  books.forEach((book, slot) => {
    if (slot >= SPINE_BATCH) return;
    const cx = (slot % SPINE_COLS) * SPINE_TILE_W;
    const cy = Math.floor(slot / SPINE_COLS) * SPINE_TILE_H;
    const x = cx + GUTTER;
    const y = cy + GUTTER;
    drawSpineTile(ctx, book, x, y, iw, ih, iw / 60);

    // Bleed gutter: replicate the outermost pixel rows/columns.
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, x, y, 1, ih, cx, y, GUTTER, ih);
    ctx.drawImage(canvas, x + iw - 1, y, 1, ih, x + iw, y, GUTTER, ih);
    ctx.drawImage(canvas, cx, y, SPINE_TILE_W, 1, cx, cy, SPINE_TILE_W, GUTTER);
    ctx.drawImage(canvas, cx, y + ih - 1, SPINE_TILE_W, 1, cx, y + ih, SPINE_TILE_W, GUTTER);
    ctx.restore();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = MAX_ANISOTROPY;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** High-resolution standalone spine for the pulled hero book (256×1024). */
export function createHeroSpineTexture(book: BookSummary): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  drawSpineTile(ctx, book, 0, 0, 256, 1024, 256 / 60);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = MAX_ANISOTROPY;
  return tex;
}

/** Cloth back cover with a small embossed title block, for the hero book. */
export function createHeroBackTexture(book: BookSummary): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  const rand = mulberry32(book.id * 48271);
  const primary = book.color?.primary ?? '#5a4632';
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 512, 768);
  for (let i = 0; i < 9000; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(rand() * 512, rand() * 768, 1, 1);
  }
  const grad = ctx.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0.25)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.05)');
  grad.addColorStop(1, 'rgba(0,0,0,0.25)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 768);

  // Embossed border + centered title.
  ctx.strokeStyle = book.color?.secondary ?? '#c9a227';
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 3;
  ctx.strokeRect(36, 36, 440, 696);
  ctx.globalAlpha = 1;
  ctx.fillStyle = book.color?.text ?? '#f5efe2';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 40px Georgia, serif';
  const title = book.title || 'Untitled';
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > 380 && line) {
      lines.push(line);
      line = word;
    } else line = test;
    if (lines.length >= 5) break;
  }
  if (line && lines.length < 6) lines.push(line);
  lines.slice(0, 6).forEach((l, i) => {
    ctx.fillText(l, 256, 300 + (i - (lines.length - 1) / 2) * 52);
  });
  ctx.font = 'italic 26px Georgia, serif';
  ctx.globalAlpha = 0.85;
  ctx.fillText(lastName(book.authorSort, book.authors), 256, 620);
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = MAX_ANISOTROPY;
  return tex;
}