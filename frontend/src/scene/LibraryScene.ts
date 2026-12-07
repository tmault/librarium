import * as THREE from 'three';
import type {
  BookSummary,
  CameraMode,
  CameraMinimapState,
  GroupingMode,
  LayoutMode,
  LibraryPayload,
  LibrarySceneCallbacks,
  LightingMode,
  SceneSectionInfo,
} from '../types/library';
import { Architecture } from './architectureBuilder';
import { BookRenderer, loadCoverAtlas } from './bookRenderer';
import { CameraController } from './cameraController';
import { HeroBook } from './inspectBook';
import { computeLayout, type LayoutResult } from './layoutEngine';
import type { HeroLightPose } from './lightingRig';
import { createEnvironment, createMaterials, type MaterialSet } from './materials';
import { PostFX } from './postfx';
import { ShelfDressing } from './shelfDressing';
import { QUALITY_SETTINGS, detectQualityTier, rememberQualityTier, setGlobalQualityTier, type QualityTier } from './fx/quality';

/** Max device pixel ratio — 1.5 keeps HDR bloom + MSAA affordable on retina screens. */
const MAX_DPR = 1.5;
/** How long to keep refreshing shadows after an animated layout change (covers the book flight). */
const LAYOUT_SHADOW_HOLD = 2.8;
/** Short shadow refresh window after a hover / selection nudges a book on its shelf. */
const NUDGE_SHADOW_HOLD = 0.6;

/** Reading desks etc. the architecture places itself, if it exposes them (walk-mode collision). */
function walkObstaclesOf(arch: Architecture): ReadonlyArray<{ x: number; z: number; rotY: number; hx: number; hz: number }> {
  return (arch as unknown as { walkObstacles?: Array<{ x: number; z: number; rotY: number; hx: number; hz: number }> }).walkObstacles ?? [];
}

/**
 * Librarium — the self-contained 3D interactive library engine.
 * Mounts onto an HTMLDivElement; no React dependency. Implements the public
 * contract in shared/API_CONTRACT.md exactly.
 */
export class LibraryScene {
  private container: HTMLElement;
  private callbacks: LibrarySceneCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controller: CameraController;
  private mats: MaterialSet;
  private envTexture: THREE.Texture;
  private clock = new THREE.Clock();
  private raf = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private postfx: PostFX;
  private quality: QualityTier = 'high';
  private dpr = 1;
  /** Clock time until which the on-demand shadow map is re-rendered every frame. */
  private shadowHoldUntil = 0;
  private heroPose: HeroLightPose = {
    pos: new THREE.Vector3(),
    cameraRight: new THREE.Vector3(),
    cameraUp: new THREE.Vector3(),
    towardCamera: new THREE.Vector3(),
  };
  private tmpBack = new THREE.Vector3();

  private payload: LibraryPayload | null = null;
  private bookMap = new Map<number, BookSummary>();
  private layoutResult: LayoutResult | null = null;
  private architecture: Architecture | null = null;
  private dressing: ShelfDressing | null = null;
  private bookRenderer: BookRenderer | null = null;
  private coverTextures: THREE.Texture[] = [];
  private hero: HeroBook | null = null;
  private returningHero: HeroBook | null = null;

  private layoutMode: LayoutMode = 'stacks';
  private groupingMode: GroupingMode = 'genre';
  private lightingMode: LightingMode = 'evening';
  private highlighted: Set<number> | null = null;
  private highlightedPoints: Array<{ x: number; z: number; id: number }> = [];
  private selectedId: number | null = null;
  private hoverId: number | null = null;

  private buildToken = 0;
  private readyFired = false;
  private firstBuild = true;

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: 'orbit' | 'pan' | 'hero' | 'pinch' | null = null;
  private downInfo = { x: 0, y: 0, time: 0, moved: 0 };
  private pinchDist = 0;
  private lastHoverCast = 0;
  private lastEmit = 0;
  private lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private lastCamTarget = new THREE.Vector3(Infinity, Infinity, Infinity);
  private cameraDirty = true;

  constructor(container: HTMLElement, callbacks: LibrarySceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) (window as unknown as { __librarium?: unknown }).__librarium = this;

    // MSAA happens in the HalfFloat composer target, so the default framebuffer needs none.
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral tone mapping keeps cover blues/reds/whites true (no ACES orange shift).
    // Applied by the OutputPass at the end of the post chain.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows are rendered on demand (see invalidateShadows) — a big FPS win for a static hall.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    container.appendChild(canvas);

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
    this.camera.position.set(8, 12, 22);

    this.mats = createMaterials(this.renderer);
    this.envTexture = createEnvironment(this.renderer);
    this.scene.environment = this.envTexture;

    this.quality = detectQualityTier(this.renderer);
    setGlobalQualityTier(this.quality);
    this.postfx = new PostFX(this.renderer, this.scene, this.camera, this.lightingMode, this.quality);

    this.controller = new CameraController(this.camera, canvas);
    this.controller.setLayoutMode(this.layoutMode);
    this.controller.onResetRequest = () => this.resetCamera();
    this.controller.onEscape = () => this.selectBookById(null);
    this.controller.onModeChange = (m) => this.callbacks.onCameraModeChange?.(m);
    this.controller.onArrivalChange = (a) => this.callbacks.onArrivalChange?.(a);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerLeave);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.clock.start();
    this.raf = requestAnimationFrame(this.tick);
  }

  // -------------------------------------------------------------------------
  // Public contract
  // -------------------------------------------------------------------------

  setLibrary(payload: LibraryPayload): void {
    if (this.disposed) return;
    this.payload = payload;
    this.bookMap = new Map(payload.books.map((b) => [b.id, b]));
    this.teardownWorld();

    const token = ++this.buildToken;
    const result = computeLayout(payload, this.layoutMode, this.groupingMode);
    this.layoutResult = result;
    this.controller.setLayoutMode(this.layoutMode);
    this.controller.setBounds(result.worldBounds, result.architecture);
    this.rebuildHighlightedPoints();

    const atlas = payload.meta.atlas;
    const indices = Array.from({ length: Math.max(1, atlas.count) }, (_, i) => i);
    Promise.all(indices.map((i) => loadCoverAtlas(i, atlas.version))).then((textures) => {
      if (this.disposed || token !== this.buildToken) {
        for (const t of textures) t.dispose();
        return;
      }
      this.coverTextures = textures;
      const texMap = new Map<number, THREE.Texture>();
      textures.forEach((t, i) => texMap.set(i, t));

      this.bookRenderer = new BookRenderer(this.scene, payload, texMap);
      this.bookRenderer.setLightingMood(this.lightingMode);
      this.bookRenderer.setPlacements(result.placements, false);
      this.bookRenderer.setHighlight(this.highlighted);
      this.architecture = new Architecture(
        this.scene, result.architecture, result.worldBounds, this.mats, this.renderer, this.lightingMode,
      );
      this.controller.setWalkObstacles(walkObstaclesOf(this.architecture));
      this.dressing = new ShelfDressing(this.scene, result.architecture.dressing);
      this.dressing.setDimmed(!!this.highlighted);
      this.callbacks.onSectionsChange(result.sections);
      this.cameraDirty = true;
      this.invalidateShadows();
      if (this.firstBuild) {
        this.firstBuild = false;
        this.controller.reset(false);
        this.controller.startArrival();
      }
      if (!this.readyFired) {
        this.readyFired = true;
        this.callbacks.onReady();
      }
    });
  }

  setLayout(layout: LayoutMode): void {
    if (this.disposed || layout === this.layoutMode) return;
    this.layoutMode = layout;
    this.controller.setLayoutMode(layout);
    this.rebuildLayout(true);
  }

  setGrouping(grouping: GroupingMode): void {
    if (this.disposed || grouping === this.groupingMode) return;
    this.groupingMode = grouping;
    this.rebuildLayout(true);
  }

  setLighting(lighting: LightingMode): void {
    if (this.disposed) return;
    this.lightingMode = lighting;
    this.architecture?.setMood(lighting);
    this.bookRenderer?.setLightingMood(lighting);
    this.postfx.setMood(lighting);
  }

  /** Rendering quality tier ('low' | 'high' | 'ultra'): AO, bokeh, grain/CA, MSAA, DPR cap, shadow map size. */
  setQuality(tier: QualityTier): void {
    if (this.disposed || tier === this.quality) return;
    this.quality = tier;
    setGlobalQualityTier(tier);
    rememberQualityTier(tier);
    this.postfx.setQuality(tier);
    this.architecture?.rig.setQuality(tier);
    this.resize();
    this.invalidateShadows();
  }

  getQuality(): QualityTier {
    return this.quality;
  }

  setHighlightedBookIds(ids: Set<number> | null): void {
    if (this.disposed) return;
    this.highlighted = ids;
    this.bookRenderer?.setHighlight(ids);
    this.dressing?.setDimmed(!!ids);
    this.rebuildHighlightedPoints();
    this.cameraDirty = true;
  }

  selectBookById(bookId: number | null, flyTo = false): void {
    if (this.disposed) return;
    if (bookId == null) {
      this.deselect();
      return;
    }
    const book = this.bookMap.get(bookId);
    if (!book || !this.bookRenderer) return;
    if (this.selectedId === bookId) {
      if (flyTo) this.flyToBook(bookId);
      return;
    }
    // Retire any previous hero instantly.
    if (this.hero) {
      this.hero.dispose();
      this.hero = null;
    }
    if (this.returningHero) {
      this.returningHero.dispose();
      this.returningHero = null;
    }
    this.bookRenderer.setHidden(null);

    const rec = this.bookRenderer.getRecord(bookId);
    if (!rec) return;
    this.selectedId = bookId;
    this.controller.beginInspect();
    this.bookRenderer.setHidden(bookId);
    this.hero = new HeroBook(this.scene, book, { pos: rec.pos.clone(), quat: rec.quat.clone() });
    this.invalidateShadows(NUDGE_SHADOW_HOLD);
    this.callbacks.onSelectBook(book);
    if (flyTo) this.flyToBook(bookId);
  }

  flyToSection(sectionId: string): void {
    if (this.disposed || !this.layoutResult) return;
    const section = this.layoutResult.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const { x, z } = section.center;
    if (this.layoutMode === 'rotunda') {
      const len = Math.max(0.001, Math.hypot(x, z));
      const dx = x / len;
      const dz = z / len;
      this.controller.flyTo(
        new THREE.Vector3(x - dx * 6.5, 4.2, z - dz * 6.5),
        new THREE.Vector3(x + dx * 0.6, 1.4, z + dz * 0.6),
        1.25,
      );
    } else {
      this.controller.flyTo(
        new THREE.Vector3(x + 2.6, 4.0, z + 7.4),
        new THREE.Vector3(x, 1.3, z),
        1.25,
      );
    }
  }

  flyToWorldPosition(x: number, z: number): void {
    if (this.disposed) return;
    this.controller.flyTo(
      new THREE.Vector3(x + 3, 4.6, z + 7.5),
      new THREE.Vector3(x, 1.1, z),
      1.2,
    );
  }

  surpriseMe(candidateIds?: number[]): BookSummary | null {
    if (this.disposed || !this.payload) return null;
    let pool: BookSummary[];
    if (candidateIds && candidateIds.length) {
      pool = candidateIds.map((id) => this.bookMap.get(id)).filter((b): b is BookSummary => !!b);
    } else {
      pool = this.payload.books;
    }
    if (!pool.length) return null;
    const book = pool[Math.floor(Math.random() * pool.length)];
    this.selectBookById(book.id, true);
    return book;
  }

  resetCamera(): void {
    if (this.disposed) return;
    this.controller.reset(true);
  }

  /** Orbit overview ↔ eye-level walk mode (reported back via onCameraModeChange). */
  setCameraMode(mode: CameraMode): void {
    if (this.disposed) return;
    this.controller.setMode(mode);
  }

  getCameraMode(): CameraMode {
    return this.controller.cameraMode;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buildToken++;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerUp);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.controller.dispose();
    this.teardownWorld();
    this.postfx.dispose();
    this.mats.dispose();
    this.envTexture.dispose();
    this.scene.environment = null;
    this.scene.clear();
    this.renderer.dispose();
    canvas.remove();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private teardownWorld(): void {
    if (this.selectedId != null) {
      this.selectedId = null;
      this.callbacks.onSelectBook(null);
    }
    if (this.hero) {
      this.hero.dispose();
      this.hero = null;
    }
    if (this.returningHero) {
      this.returningHero.dispose();
      this.returningHero = null;
    }
    if (this.bookRenderer) {
      this.bookRenderer.dispose();
      this.bookRenderer = null;
    }
    if (this.architecture) {
      this.architecture.dispose(this.scene);
      this.architecture = null;
    }
    this.dressing?.dispose();
    this.dressing = null;
    for (const t of this.coverTextures) t.dispose();
    this.coverTextures = [];
    this.hoverId = null;
  }

  private rebuildLayout(animate: boolean): void {
    if (!this.payload || !this.bookRenderer) return;
    // A layout move invalidates the pulled book's shelf slot.
    if (this.selectedId != null) {
      this.selectedId = null;
      if (this.hero) {
        this.hero.dispose();
        this.hero = null;
      }
      if (this.returningHero) {
        this.returningHero.dispose();
        this.returningHero = null;
      }
      this.bookRenderer.setHidden(null);
      this.callbacks.onSelectBook(null);
    }
    const result = computeLayout(this.payload, this.layoutMode, this.groupingMode);
    this.layoutResult = result;
    this.controller.setBounds(result.worldBounds, result.architecture);
    this.bookRenderer.setPlacements(result.placements, animate);
    if (this.architecture) this.architecture.dispose(this.scene);
    this.architecture = new Architecture(
      this.scene, result.architecture, result.worldBounds, this.mats, this.renderer, this.lightingMode,
    );
    this.controller.setWalkObstacles(walkObstaclesOf(this.architecture));
    this.dressing?.dispose();
    this.dressing = new ShelfDressing(this.scene, result.architecture.dressing, animate);
    this.dressing.setDimmed(!!this.highlighted);
    this.rebuildHighlightedPoints();
    this.callbacks.onSectionsChange(result.sections);
    this.cameraDirty = true;
    this.invalidateShadows(animate ? LAYOUT_SHADOW_HOLD : 0);
  }

  /** Re-render the on-demand shadow map now, and keep doing so for `hold` seconds. */
  private invalidateShadows(hold = 0): void {
    this.renderer.shadowMap.needsUpdate = true;
    this.shadowHoldUntil = Math.max(this.shadowHoldUntil, this.clock.elapsedTime + hold);
  }

  private deselect(): void {
    if (this.selectedId == null) return;
    this.selectedId = null;
    this.controller.endInspect();
    this.callbacks.onSelectBook(null);
    if (this.hero) {
      const hero = this.hero;
      this.hero = null;
      hero.onReturned = () => {
        this.bookRenderer?.setHidden(null);
        hero.dispose();
      };
      hero.returnToShelf();
      this.returningHero = hero;
      this.invalidateShadows(NUDGE_SHADOW_HOLD);
    } else {
      this.bookRenderer?.setHidden(null);
    }
  }

  private flyToBook(bookId: number): void {
    const rec = this.bookRenderer?.getRecord(bookId);
    if (!rec) return;
    const pos = rec.pos.clone().addScaledVector(rec.outward, 2.15).add(new THREE.Vector3(0, 0.4, 0));
    const target = rec.pos.clone().addScaledVector(rec.outward, 0.25).add(new THREE.Vector3(0, 0.05, 0));
    this.controller.flyTo(pos, target, 1.15);
  }

  private rebuildHighlightedPoints(): void {
    const pts: Array<{ x: number; z: number; id: number }> = [];
    if (this.highlighted && this.layoutResult) {
      for (const id of this.highlighted) {
        if (pts.length >= 600) break;
        const p = this.layoutResult.placements.get(id);
        if (p) pts.push({ x: p.position.x, z: p.position.z, id });
      }
    }
    this.highlightedPoints = pts;
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, QUALITY_SETTINGS[this.quality].maxDpr);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.postfx.setSize(w, h, this.dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private setNdc(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  private signHit(clientX: number, clientY: number): string | null {
    if (!this.architecture) return null;
    this.setNdc(clientX, clientY);
    const hits = this.raycaster.intersectObjects(this.architecture.signMeshes, false);
    for (const h of hits) {
      const id = h.object.userData.sectionId as string | undefined;
      if (id) return id;
    }
    return null;
  }

  private heroHit(clientX: number, clientY: number): boolean {
    if (!this.hero || this.hero.isGone) return false;
    this.setNdc(clientX, clientY);
    return this.raycaster.intersectObject(this.hero.group, true).length > 0;
  }

  // --- Pointer gestures -----------------------------------------------------

  private onPointerDown = (e: PointerEvent): void => {
    if (this.disposed) return;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.controller.cancelFlight();
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.gesture = 'pinch';
      return;
    }
    this.downInfo = { x: e.clientX, y: e.clientY, time: performance.now(), moved: 0 };
    if (this.heroHit(e.clientX, e.clientY)) {
      this.gesture = 'hero';
    } else if (e.button === 2 || e.shiftKey) {
      this.gesture = 'pan';
    } else {
      this.gesture = 'orbit';
    }
    this.renderer.domElement.style.cursor = 'grabbing';
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.disposed) return;
    const prev = this.pointers.get(e.pointerId);
    if (prev && this.gesture) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;
      this.downInfo.moved += Math.abs(dx) + Math.abs(dy);
      if (this.gesture === 'pinch' && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        this.controller.zoomBy((this.pinchDist - dist) * 3);
        this.pinchDist = dist;
        this.controller.panBy(dx * 0.5, dy * 0.5);
      } else if (this.gesture === 'hero') {
        this.hero?.drag(dx, dy, this.clock.elapsedTime);
      } else if (this.gesture === 'pan') {
        this.controller.panBy(dx, dy);
      } else {
        this.controller.orbitBy(dx, dy);
      }
      return;
    }

    // Hover raycast, throttled to ~28 Hz.
    const now = performance.now();
    if (now - this.lastHoverCast < 35) return;
    this.lastHoverCast = now;

    const signId = this.signHit(e.clientX, e.clientY);
    if (signId) {
      this.setHover(null, e);
      this.renderer.domElement.style.cursor = 'pointer';
      return;
    }
    if (this.bookRenderer) {
      this.setNdc(e.clientX, e.clientY);
      const hit = this.bookRenderer.raycast(this.raycaster);
      this.renderer.domElement.style.cursor = hit ? 'pointer' : 'grab';
      this.setHover(hit ? hit.book : null, e);
    }
  };

  private setHover(book: BookSummary | null, e: PointerEvent): void {
    const id = book ? book.id : null;
    if (id !== this.hoverId) {
      this.hoverId = id;
      this.bookRenderer?.setHover(id);
      this.invalidateShadows(NUDGE_SHADOW_HOLD);
      this.callbacks.onHoverBook(book, book ? { x: e.clientX, y: e.clientY } : null);
    } else if (book) {
      this.callbacks.onHoverBook(book, { x: e.clientX, y: e.clientY });
    }
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (this.disposed) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2 && this.gesture === 'pinch') {
      this.gesture = null;
    }
    if (this.pointers.size === 0) {
      const wasGesture = this.gesture;
      this.gesture = null;
      this.renderer.domElement.style.cursor = 'grab';
      const elapsed = performance.now() - this.downInfo.time;
      if (wasGesture && wasGesture !== 'pinch' && this.downInfo.moved < 6 && elapsed < 500) {
        this.handleClick(e.clientX, e.clientY);
      }
    }
  };

  private onPointerLeave = (): void => {
    if (this.hoverId != null) {
      this.hoverId = null;
      this.bookRenderer?.setHover(null);
      this.callbacks.onHoverBook(null, null);
    }
  };

  private handleClick(clientX: number, clientY: number): void {
    if (this.heroHit(clientX, clientY)) return; // already inspecting
    const signId = this.signHit(clientX, clientY);
    if (signId) {
      this.flyToSection(signId);
      return;
    }
    if (this.bookRenderer) {
      this.setNdc(clientX, clientY);
      const hit = this.bookRenderer.raycast(this.raycaster);
      if (hit) {
        this.selectBookById(hit.book.id, true);
        return;
      }
    }
    this.selectBookById(null);
  }

  // --- Frame loop -----------------------------------------------------------

  private tick = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.min(0.05, this.clock.getDelta());
    const time = this.clock.elapsedTime;

    this.controller.update(dt);
    this.bookRenderer?.update(dt, time);
    this.hero?.update(dt, time, this.camera);
    if (this.returningHero) {
      this.returningHero.update(dt, time, this.camera);
      if (this.returningHero.isGone) this.returningHero = null;
    }
    this.architecture?.update(dt, time);
    this.dressing?.update(dt);
    this.updateLighting(dt, time);
    this.postfx.render(dt);
    this.maybeEmitCamera(time);
  };

  /** Drive the lamp pool / hero key light, post FX, and on-demand shadow invalidation. */
  private updateLighting(dt: number, time: number): void {
    const rig = this.architecture?.rig;
    const hero = this.hero && !this.hero.isGone ? this.hero : null;
    if (rig) {
      rig.setFocus(this.controller.getTarget());
      if (hero) {
        const pose = this.heroPose;
        hero.group.getWorldPosition(pose.pos);
        this.camera.matrixWorld.extractBasis(pose.cameraRight, pose.cameraUp, this.tmpBack);
        pose.towardCamera.copy(this.camera.position).sub(pose.pos).normalize();
        rig.setHero(pose);
      } else {
        rig.setHero(null);
      }
    }
    this.postfx.setInspecting(!!hero, hero ? this.heroPose.pos : null);
    this.postfx.update(dt);

    const books = this.bookRenderer as unknown as { isTransitioning?: boolean } | null;
    if (
      time < this.shadowHoldUntil ||
      rig?.isTransitioning ||
      books?.isTransitioning ||
      hero ||
      this.returningHero
    ) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  private maybeEmitCamera(time: number): void {
    if (time - this.lastEmit < 0.066) return;
    const pos = this.camera.position;
    const target = this.controller.target;
    const changed =
      pos.distanceToSquared(this.lastCamPos) > 1e-6 ||
      target.distanceToSquared(this.lastCamTarget) > 1e-6;
    if (!changed && !this.cameraDirty) return;
    this.lastEmit = time;
    this.lastCamPos.copy(pos);
    this.lastCamTarget.copy(target);
    this.cameraDirty = false;
    const bounds = this.layoutResult?.worldBounds ?? { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };
    const sections: SceneSectionInfo[] = this.layoutResult?.sections ?? [];
    const state: CameraMinimapState = {
      cameraX: pos.x,
      cameraZ: pos.z,
      targetX: target.x,
      targetZ: target.z,
      yaw: this.controller.yaw,
      worldBounds: bounds,
      sections,
      highlightedPoints: this.highlightedPoints,
    };
    this.callbacks.onCameraMove(state);
  }
}