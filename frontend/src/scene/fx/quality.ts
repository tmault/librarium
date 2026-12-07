import type * as THREE from 'three';

/** Rendering quality tier. 'high' is the default; 'low' targets integrated / mobile GPUs. */
export type QualityTier = 'low' | 'high' | 'ultra';

export const QUALITY_TIERS: readonly QualityTier[] = ['low', 'high', 'ultra'];

export interface QualitySettings {
  /** Device-pixel-ratio cap for the canvas + composer. */
  maxDpr: number;
  /** MSAA samples in the HDR composer target (clamped to the GPU's maxSamples). */
  msaa: number;
  /** Screen-space ambient occlusion (GTAO). */
  ao: boolean;
  /** GTAO horizon samples (3 directions × steps). */
  aoSamples: number;
  /** AO buffer resolution relative to the drawing buffer (0.5 = half-res + bilateral upsample). */
  aoScale: number;
  /** Bokeh depth of field while inspecting a pulled book. */
  dof: boolean;
  /** Golden-angle gather taps for the bokeh. */
  dofTaps: number;
  /** Animated film grain amplitude (0 = off; a static ±½ LSB dither is always applied). */
  grain: number;
  /** Radial chromatic aberration strength in UV units at the frame corners (0 = off). */
  chromatic: number;
  /** Directional (sun / moon) shadow map edge length cap. */
  shadowMapSize: number;
}

export const QUALITY_SETTINGS: Record<QualityTier, QualitySettings> = {
  low: {
    maxDpr: 1,
    msaa: 2,
    ao: false,
    aoSamples: 0,
    aoScale: 0.5,
    dof: false,
    dofTaps: 0,
    grain: 0,
    chromatic: 0,
    shadowMapSize: 1024,
  },
  high: {
    maxDpr: 1.5,
    msaa: 4,
    ao: true,
    aoSamples: 12,
    aoScale: 0.5,
    dof: true,
    dofTaps: 32,
    grain: 0.022,
    chromatic: 0,
    shadowMapSize: 2048,
  },
  ultra: {
    maxDpr: 2,
    msaa: 4,
    ao: true,
    aoSamples: 16,
    aoScale: 1,
    dof: true,
    dofTaps: 48,
    grain: 0.026,
    chromatic: 0.0016,
    shadowMapSize: 4096,
  },
};

let currentTier: QualityTier = 'high';

/** Process-wide tier so modules rebuilt per layout (e.g. the lighting rig) start at the right level. */
export function getQualityTier(): QualityTier {
  return currentTier;
}

export function setGlobalQualityTier(tier: QualityTier): void {
  currentTier = tier;
}

export function isQualityTier(v: unknown): v is QualityTier {
  return v === 'low' || v === 'high' || v === 'ultra';
}

const STORAGE_KEY = 'librarium.quality';

/**
 * Pick the starting tier: `?quality=` URL override, then a remembered choice
 * (localStorage `librarium.quality`), then a conservative GPU sniff — software
 * rasterisers, old integrated chips and GPUs without 4× MSAA get 'low'.
 */
export function detectQualityTier(renderer: THREE.WebGLRenderer): QualityTier {
  try {
    const q = new URLSearchParams(window.location.search).get('quality');
    if (isQualityTier(q)) return q;
  } catch {
    /* ignore */
  }
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isQualityTier(saved)) return saved;
  } catch {
    /* storage blocked */
  }
  const caps = renderer.capabilities;
  if ((caps.maxSamples || 0) < 4 || caps.maxTextureSize < 4096) return 'low';
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    if (/swiftshader|llvmpipe|softpipe|software|microsoft basic/i.test(name)) return 'low';
    if (/mali-[gt]?[0-9]{1,2}\b|adreno \(tm\) [3-5][0-9]{2}|powervr|intel.*hd graphics [2-5][0-9]{2}\b/i.test(name)) return 'low';
  } catch {
    /* ignore */
  }
  // Very large drawing buffers (4K+ at high DPR) on mobile-class devices.
  const px = window.screen.width * window.screen.height * (window.devicePixelRatio || 1) ** 2;
  if (px > 3840 * 2160 * 1.5 && /Mobi|Android/i.test(navigator.userAgent)) return 'low';
  return 'high';
}

/** Remember a user-chosen tier for the next visit (best effort). */
export function rememberQualityTier(tier: QualityTier): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, tier);
  } catch {
    /* storage blocked */
  }
}
