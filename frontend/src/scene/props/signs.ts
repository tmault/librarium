import * as THREE from 'three';
import type { LayoutMode } from '../../types/library';
import type { BaySpec, SignSpec } from '../layoutEngine';
import { box, frameY, pushXf, remapUV, type Parts } from '../geomUtils';
import { mulberry32 } from '../materials';
import { rod } from './sconces';

/**
 * Section signage packed into ONE Canvas2D atlas: every plaque face merges
 * into a single mesh, frames and brackets merge into the brass buckets, and
 * clicks are caught by invisible (never-drawn) proxy boxes — three.js r171's
 * Raycaster tests only layers, not `visible`, so hidden proxies still hit.
 */

const ATLAS = 2048;
const PLAQUE_H = 0.54;
const FRAME_H = 0.66;

function drawPlaque(ctx: CanvasRenderingContext2D, sign: SignSpec): void {
  // Virtual 1024 × 256 plaque.
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#36261a');
  grad.addColorStop(0.5, '#241708');
  grad.addColorStop(1, '#170e05');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 256);
  const rand = mulberry32(sign.name.length * 977 + sign.count);
  ctx.globalAlpha = 0.1;
  for (let i = 0; i < 90; i++) {
    ctx.strokeStyle = rand() > 0.5 ? '#5c4126' : '#0d0703';
    ctx.lineWidth = 1;
    const y = rand() * 256;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(340, y + (rand() - 0.5) * 10, 680, y + (rand() - 0.5) * 10, 1024, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Gold-foil double border with corner dots.
  const foil = ctx.createLinearGradient(0, 0, 1024, 256);
  foil.addColorStop(0, '#a8823c');
  foil.addColorStop(0.45, '#f0d590');
  foil.addColorStop(0.55, '#d9b56a');
  foil.addColorStop(1, '#9c7634');
  ctx.strokeStyle = foil;
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, 996, 228);
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, 968, 200);
  ctx.fillStyle = foil;
  for (const [x, y] of [[28, 28], [996, 28], [28, 228], [996, 228]]) {
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  const label = `${sign.name.toUpperCase()} · ${sign.count}`;
  let fontSize = 66;
  ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
  while (ctx.measureText(label).width > 900 && fontSize > 24) {
    fontSize -= 3;
    ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = ctx.createLinearGradient(0, 80, 0, 160);
  text.addColorStop(0, '#f6e0a0');
  text.addColorStop(0.5, '#e2c070');
  text.addColorStop(1, '#b8913f');
  ctx.shadowColor = 'rgba(0,0,0,0.75)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = text;
  ctx.fillText(label, 512, 116);
  ctx.shadowColor = 'transparent';

  // Accent keel line flanked by gilt diamonds.
  ctx.fillStyle = sign.accent;
  ctx.fillRect(312, 192, 400, 7);
  ctx.fillStyle = '#d9b56a';
  for (const x of [296, 728]) {
    ctx.beginPath();
    ctx.moveTo(x, 186);
    ctx.lineTo(x + 8, 195.5);
    ctx.lineTo(x, 205);
    ctx.lineTo(x - 8, 195.5);
    ctx.closePath();
    ctx.fill();
  }
}

export interface SignAtlas {
  texture: THREE.CanvasTexture;
  /** UV rect per sign index: [u0, v0, u1, v1]. */
  rects: Array<[number, number, number, number]>;
}

/** Pack all plaques: 2×8 grid of 1024×256 up to 16 signs, then 4×16, 8×32… so every sign fits. */
export function buildSignAtlas(signs: SignSpec[]): SignAtlas {
  let cols = 2;
  while (cols * cols * 4 < signs.length && cols < 32) cols *= 2;
  const cellW = ATLAS / cols;
  const cellH = cellW / 4;
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  canvas.height = ATLAS;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  ctx.fillStyle = '#170e05';
  ctx.fillRect(0, 0, ATLAS, ATLAS);
  const rects: SignAtlas['rects'] = [];
  const pad = 2;
  signs.forEach((sign, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x0 = col * cellW;
    const y0 = row * cellH;
    ctx.save();
    ctx.setTransform(cellW / 1024, 0, 0, cellH / 256, x0, y0);
    drawPlaque(ctx, sign);
    ctx.restore();
    rects.push([
      (x0 + pad) / ATLAS,
      1 - (y0 + cellH - pad) / ATLAS,
      (x0 + cellW - pad) / ATLAS,
      1 - (y0 + pad) / ATLAS,
    ]);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return { texture, rects };
}

export interface SignBuildResult {
  atlas: SignAtlas;
  proxies: THREE.Mesh[];
  proxyGeometry: THREE.BoxGeometry;
  proxyMaterial: THREE.MeshBasicMaterial;
}

/**
 * Merge every sign into the buckets: atlas faces → signFace, brass frames →
 * brass, mounting rods → brassFade (dithered), backs → darkEnv. Mounting
 * adapts to what supports the sign: posts onto a bay cornice below it,
 * brackets back to a bay behind it, or free-standing floor stanchions.
 */
export function buildSigns(parts: Parts, signs: SignSpec[], bays: BaySpec[], _layout: LayoutMode): SignBuildResult {
  const atlas = buildSignAtlas(signs);
  const proxyGeometry = new THREE.BoxGeometry(1, FRAME_H, 0.1);
  const proxyMaterial = new THREE.MeshBasicMaterial({ visible: false });
  const proxies: THREE.Mesh[] = [];
  // A sign backed by another plaque (one per bay face) gets a finished
  // dark-wood back; every other sign — free-standing, or on a rotunda bay
  // whose back faces the outer walkway — is gilt-lettered on both sides.
  const hasPartner = (a: SignSpec) =>
    signs.some(
      (b) => b !== a && Math.hypot(b.x - a.x, b.z - a.z) < 1.2 && Math.cos(b.rotY - a.rotY) < -0.9,
    );
  const inv = new THREE.Matrix4();
  const tmp = new THREE.Vector3();

  signs.forEach((sign, i) => {
    const m = frameY(sign.x, sign.y, sign.z, sign.rotY);
    const w = sign.width;
    const [u0, v0, u1, v1] = atlas.rects[i];

    const front = new THREE.PlaneGeometry(w, PLAQUE_H);
    remapUV(front, u0, v0, u1, v1);
    front.translate(0, 0, 0.032);
    const faces = [front];
    if (!hasPartner(sign)) {
      const back = new THREE.PlaneGeometry(w, PLAQUE_H);
      remapUV(back, u0, v0, u1, v1);
      back.rotateY(Math.PI);
      back.translate(0, 0, -0.032);
      faces.push(back);
    } else {
      const back = box(w, PLAQUE_H, 0.01, 0, 0, -0.03, 1.4);
      pushXf(parts.darkEnv, m, back);
    }
    pushXf(parts.signFace, m, ...faces);

    // Brass frame: four moulded rails around a thin core.
    const brass: THREE.BufferGeometry[] = [
      box(w + 0.12, 0.06, 0.07, 0, FRAME_H / 2 - 0.03, 0),
      box(w + 0.12, 0.06, 0.07, 0, -FRAME_H / 2 + 0.03, 0),
      box(0.06, FRAME_H, 0.07, -(w / 2 + 0.03), 0, 0),
      box(0.06, FRAME_H, 0.07, w / 2 + 0.03, 0, 0),
      box(w, PLAQUE_H, 0.04, 0, 0, 0),
      box(0.18, 0.05, 0.08, 0, FRAME_H / 2 + 0.025, 0),
    ];
    pushXf(parts.brass, m, ...brass);

    // Find the support: a bay under the sign, or one just behind it.
    inv.copy(m).invert();
    let mount: { kind: 'top'; topY: number } | { kind: 'behind'; dz: number; topY: number } | null = null;
    for (const bay of bays) {
      tmp.set(bay.x, 0, bay.z).applyMatrix4(inv);
      const dx = tmp.x;
      const dz = tmp.z;
      const topY = bay.height + 0.17;
      if (Math.abs(dz) < 0.45 && Math.abs(dx) < bay.width / 2) {
        mount = { kind: 'top', topY };
        break;
      }
      if (dz < -0.3 && dz > -1.8 && Math.abs(dx) < bay.width / 2) mount = { kind: 'behind', dz, topY };
    }
    const fade: THREE.BufferGeometry[] = [];
    const feet: THREE.BufferGeometry[] = [];
    const bottomY = -FRAME_H / 2;
    const xs = [-(w / 2 - 0.3), w / 2 - 0.3];
    const local = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    if (mount?.kind === 'top') {
      const drop = sign.y + bottomY - mount.topY;
      for (const x of xs) {
        if (drop > 0.01) fade.push(rod(local(x, bottomY, 0), local(x, bottomY - drop, 0), 0.014, 8));
        feet.push(box(0.08, 0.02, 0.08, x, bottomY - Math.max(0, drop) + 0.01, 0));
      }
    } else if (mount?.kind === 'behind') {
      const armY = FRAME_H / 2 - 0.12;
      for (const x of xs) {
        fade.push(rod(local(x, armY, -0.035), local(x, armY, mount.dz), 0.013, 8));
        const drop = sign.y + armY - mount.topY;
        if (drop > 0.01) fade.push(rod(local(x, armY, mount.dz), local(x, armY - drop, mount.dz), 0.013, 8));
        feet.push(box(0.07, 0.07, 0.03, x, armY, -0.05));
      }
    } else {
      // Free-standing floor stanchions.
      for (const x of xs) {
        fade.push(rod(local(x, bottomY, 0), local(x, -sign.y + 0.04, 0), 0.016, 10));
        feet.push(new THREE.CylinderGeometry(0.06, 0.1, 0.04, 18).translate(x, -sign.y + 0.02, 0));
        feet.push(box(0.36, 0.025, 0.08, x, -sign.y + 0.0125, 0));
      }
    }
    pushXf(parts.brassFade, m, ...fade);
    pushXf(parts.brass, m, ...feet);

    // Invisible click proxy (raycast-only, zero draw calls).
    const proxy = new THREE.Mesh(proxyGeometry, proxyMaterial);
    proxy.scale.set(w + 0.12, 1, 1);
    proxy.position.set(sign.x, sign.y, sign.z);
    proxy.rotation.y = sign.rotY;
    proxy.visible = false;
    proxy.userData.sectionId = sign.sectionId;
    proxy.name = `sign-proxy:${sign.sectionId}`;
    proxy.updateMatrixWorld(true);
    proxies.push(proxy);
  });

  return { atlas, proxies, proxyGeometry, proxyMaterial };
}
