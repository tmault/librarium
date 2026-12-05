import * as THREE from 'three';
import type { BookSummary } from '../types/library';
import { mulberry32 } from './materials';

/**
 * Client-generated typographic spine atlases.
 * One 2048×2048 Canvas2D atlas per batch of up to 256 books:
 * 32 columns × 8 rows of 64×256px spine tiles.
 */

export const SPINE_COLS = 32;
export const SPINE_ROWS = 8;
export const SPINE_TILE_W = 64;
export const SPINE_TILE_H = 256;
export const SPINE_BATCH = SPINE_COLS * SPINE_ROWS; // 256

export interface SpineTileUv {
  uOffset: number;
  vOffset: number;
  uScale: number;
  vScale: number;
}

export function spineTileUv(slot: number): SpineTileUv {
  const col = slot % SPINE_COLS;
  const row = Math.floor(slot / SPINE_COLS);
  return {
    uOffset: col / SPINE_COLS,
    vOffset: 1 - (row + 1) / SPINE_ROWS,
    uScale: 1 / SPINE_COLS,
    vScale: 1 / SPINE_ROWS,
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

/** Draw one spine tile (vertical book spine, text reads top→bottom). */
function drawSpineTile(
  ctx: CanvasRenderingContext2D,
  book: BookSummary,
  x: number,
  y: number,
  w: number,
  h: number,
  titleFont: string,
  authorFont: string,
): void {
  const rand = mulberry32(book.id * 2654435761);
  const primary = book.color?.primary ?? '#5a4632';
  const secondary = book.color?.secondary ?? '#c9a227';
  const textColor = book.color?.text ?? '#f5efe2';

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Base cloth color.
  ctx.fillStyle = primary;
  ctx.fillRect(x, y, w, h);

  // Woven linen noise.
  const specks = Math.floor(w * h * 0.045);
  for (let i = 0; i < specks; i++) {
    const light = rand() > 0.5;
    ctx.fillStyle = light ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(x + rand() * w, y + rand() * h, 1, 1);
  }

  // Rounded-spine illusion: darker toward both long edges.
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0.42)');
  grad.addColorStop(0.18, 'rgba(0,0,0,0.06)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.10)');
  grad.addColorStop(0.82, 'rgba(0,0,0,0.06)');
  grad.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // Decorative foil rules top & bottom.
  ctx.fillStyle = secondary;
  const ruleInset = w * 0.16;
  ctx.globalAlpha = 0.9;
  ctx.fillRect(x + ruleInset, y + h * 0.055, w - ruleInset * 2, Math.max(1.5, h * 0.006));
  ctx.fillRect(x + ruleInset, y + h * 0.075, w - ruleInset * 2, Math.max(1, h * 0.003));
  ctx.fillRect(x + ruleInset, y + h * 0.925, w - ruleInset * 2, Math.max(1.5, h * 0.006));
  ctx.fillRect(x + ruleInset, y + h * 0.905, w - ruleInset * 2, Math.max(1, h * 0.003));
  ctx.globalAlpha = 1;

  // Rotated typography: title + author, reading top→bottom.
  ctx.translate(x + w / 2, y + h * 0.11);
  ctx.rotate(Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = textColor;
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 2;
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 1;

  const title = book.title || book.sortTitle || 'Untitled';
  const author = lastName(book.authorSort, book.authors);
  const titleMax = h * 0.56;
  const authorMax = h * 0.2;

  ctx.font = titleFont;
  ctx.fillText(fitText(ctx, title, titleMax), 0, 0);
  if (author) {
    ctx.font = authorFont;
    ctx.globalAlpha = 0.92;
    ctx.fillText(fitText(ctx, author, authorMax), h * 0.62, 0);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** Generate the typographic spine atlas for one batch (≤256 books). */
export function createSpineAtlas(books: BookSummary[]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = SPINE_COLS * SPINE_TILE_W;
  canvas.height = SPINE_ROWS * SPINE_TILE_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  ctx.fillStyle = '#241a10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  books.forEach((book, slot) => {
    if (slot >= SPINE_BATCH) return;
    const col = slot % SPINE_COLS;
    const row = Math.floor(slot / SPINE_COLS);
    drawSpineTile(
      ctx,
      book,
      col * SPINE_TILE_W,
      row * SPINE_TILE_H,
      SPINE_TILE_W,
      SPINE_TILE_H,
      '600 24px Georgia, "Times New Roman", serif',
      'italic 17px Georgia, "Times New Roman", serif',
    );
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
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
  drawSpineTile(
    ctx,
    book,
    0,
    0,
    256,
    1024,
    '600 88px Georgia, "Times New Roman", serif',
    'italic 60px Georgia, "Times New Roman", serif',
  );
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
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
  tex.anisotropy = 8;
  return tex;
}