// The preview pipeline: one sequential queue shared by every kind, only for cards the user can
// see, with a bounded pool of small images.
//
// Models are produced in two phases. First every visible model gets a frame of its geometry with
// the material factors; only when that queue is empty are the textures of those models loaded, in a
// second list, and each preview is replaced by its textured frame. While a detail viewer is open the
// queue pauses so the viewer keeps the GPU.

import * as THREE from "three";

import type { Asset, Bridge } from "./bridge";
import { applyImages, buildScene, type BuiltScene, type SceneJSON } from "./scene-package";

export interface PreviewImage {
  kind: "image" | "text" | "audio" | "icon";
  /** A small frame (texture thumbnail or model render). */
  bitmap?: ImageBitmap;
  /** The first lines of a text asset. */
  text?: string;
  /** A short caption for an icon (codec and duration, type, …). */
  label?: string;
  /** The reason a preview failed, if it did. */
  error?: string;
}

interface Job {
  asset: Asset;
  card: Element;
  apply: (image: PreviewImage) => void;
}

/** A model whose flat frame is already on its card; its textures come later. */
interface TextureJob {
  asset: Asset;
  card: Element;
  apply: (image: PreviewImage) => void;
  built: BuiltScene;
  pkg: SceneJSON;
}

/** Resolves after the browser has painted the current frame. */
function nextPaint(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/** One offscreen renderer shared by every model thumbnail. */
let previewRenderer: THREE.WebGLRenderer | null = null;

function renderer(): THREE.WebGLRenderer {
  if (previewRenderer) return previewRenderer;
  const created = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  created.setPixelRatio(1);
  created.setSize(256, 256, false);
  created.outputColorSpace = THREE.SRGBColorSpace;
  previewRenderer = created;
  return created;
}

/** A 256×256 frame of a built scene, framed by its bounds. */
async function frame(built: BuiltScene): Promise<ImageBitmap> {
  const scene = new THREE.Scene();
  scene.add(built.root);
  const hemisphere = new THREE.HemisphereLight(0xffffff, 0x404050, 2.4);
  const key = new THREE.DirectionalLight(0xffffff, 2);
  key.position.set(2, 3, 2.5);
  scene.add(hemisphere, key);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  if (built.bounds) {
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    built.bounds.getSize(size);
    built.bounds.getCenter(center);
    const radius = Math.max(size.length() / 2, 0.05);
    const distance = (radius / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) * 1.1;
    camera.position
      .copy(center)
      .add(new THREE.Vector3(0.8, 0.6, 1).normalize().multiplyScalar(distance));
    camera.lookAt(center);
    camera.updateProjectionMatrix();
  } else {
    camera.position.set(2, 1.5, 2);
    camera.lookAt(0, 0, 0);
  }

  const target = renderer();
  target.setSize(256, 256, false);
  target.render(scene, camera);
  return createImageBitmap(target.domElement);
}

/**
 * A sprite's preview: its own shape, white, with the physics polygons in green. No pixels of the
 * texture are read — the shape is what tells sprites apart at this size.
 */
async function spriteShape(asset: Asset): Promise<ImageBitmap> {
  const meta = asset.meta ?? {};
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) return createImageBitmap(canvas);
  if (width <= 0 || height <= 0) return createImageBitmap(canvas);
  const scale = Math.min(232 / width, 232 / height);
  const left = (256 - width * scale) / 2;
  const top = (256 - height * scale) / 2;
  context.fillStyle = "#f2f5fa";
  context.fillRect(left, top, width * scale, height * scale);
  context.strokeStyle = "#8aa0bb";
  context.lineWidth = 1;
  context.strokeRect(left + 0.5, top + 0.5, width * scale - 1, height * scale - 1);
  // Physics polygons are in units around the pivot; the pivot sits at `pivot` of the rect.
  const pivot = meta.pivot ?? [0.5, 0.5];
  const perUnit = (meta.pixelsPerUnit ?? 100) * scale;
  const toPixel = (point: number[]) => [
    left + (width * (pivot[0] ?? 0.5) + (point[0] ?? 0) * (meta.pixelsPerUnit ?? 100)) * scale,
    top + (height * (1 - (pivot[1] ?? 0.5)) - (point[1] ?? 0) * (meta.pixelsPerUnit ?? 100)) * scale,
  ];
  context.strokeStyle = "#57d68a";
  context.lineWidth = 2;
  for (const polygon of meta.physics ?? []) {
    if (polygon.length < 2) continue;
    context.beginPath();
    polygon.forEach((point, index) => {
      const [x, y] = toPixel(point);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.closePath();
    context.stroke();
  }
  void perUnit;
  return createImageBitmap(canvas);
}

/** The first phase of a model: its shape, with the material factors only. */
async function modelGeometry(
  bridge: Bridge,
  asset: Asset,
): Promise<{ image: PreviewImage; texture?: { built: BuiltScene; pkg: SceneJSON } }> {
  const geometry = await bridge.scene(asset, false);
  const pkg = JSON.parse(geometry.json) as SceneJSON;
  const built = buildScene(pkg, geometry.bin);
  if (built.meshes === 0) {
    built.dispose();
    return { image: { kind: "icon", label: "no geometry" } };
  }
  return { image: { kind: "image", bitmap: await frame(built) }, texture: { built, pkg } };
}

/** The second phase: attach the textures and draw the same frame again. */
async function modelTextures(bridge: Bridge, task: TextureJob): Promise<PreviewImage> {
  try {
    // A 256 px frame does not need 2048 px maps: one mip below the frame is plenty.
    const images = await bridge.sceneImages(task.asset, 128);
    applyImages(task.built, JSON.parse(images.json) as SceneJSON, images.bin);
    return { kind: "image", bitmap: await frame(task.built) };
  } finally {
    task.built.dispose();
  }
}

async function produce(
  bridge: Bridge,
  asset: Asset,
): Promise<{ image: PreviewImage; texture?: { built: BuiltScene; pkg: SceneJSON } }> {
  switch (asset.kind) {
    case "texture": {
      // One level, at the card's size on a 2x display.
      const preview = await bridge.preview(asset, 256);
      const bitmap = await createImageBitmap(
        new ImageData(new Uint8ClampedArray(preview.pixels), preview.width, preview.height),
      );
      return { image: { kind: "image", bitmap } };
    }
    case "model":
      return modelGeometry(bridge, asset);
    case "sprite":
      return { image: { kind: "image", bitmap: await spriteShape(asset) } };
    case "text": {
      const text = await bridge.text(asset);
      const lines = text
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .slice(0, 6)
        .join("\n");
      return { image: { kind: "text", text: lines } };
    }
    case "audio": {
      const clip = await bridge.audio(asset, false);
      return {
        image: {
          kind: "audio",
          label: `${clip.codec} · ${clip.channels} ch · ${clip.duration.toFixed(1)} s`,
        },
      };
    }
    default:
      return { image: { kind: "icon", label: asset.type } };
  }
}

export class PreviewQueue {
  private readonly bridge: Bridge;
  private readonly onProgress?: (done: number, total: number) => void;
  private readonly pool = new Map<string, PreviewImage>();
  private readonly order: string[] = [];
  private readonly jobs: Job[] = [];
  private readonly textures: TextureJob[] = [];
  private readonly waiting = new Map<Element, Job>();
  private readonly observer: IntersectionObserver;
  private busy = false;
  private paused = false;
  private done = 0;
  private total = 0;
  private texturesStarted = false;
  private readonly limit: number;

  constructor(
    bridge: Bridge,
    options: { onProgress?: (done: number, total: number) => void; limit?: number } = {},
  ) {
    this.bridge = bridge;
    this.onProgress = options.onProgress;
    this.limit = options.limit ?? 64;
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const job = this.waiting.get(entry.target);
          if (!job) continue;
          if (entry.isIntersecting) {
            this.enqueue(job);
            continue;
          }
          // A card that was removed from the grid (the catalog was rebuilt, a viewer opened) is
          // not a card the user scrolled past: dropping it would throw away its preview and the
          // scene of its pending texture pass, and the next card would start from the flat frame.
          if (!entry.target.isConnected || this.paused) {
            this.waiting.delete(entry.target);
            this.observer.unobserve(entry.target);
            continue;
          }
          this.drop(entry.target);
        }
      },
      { rootMargin: "120px" },
    );
  }

  /** Watches a card: its preview is queued when it becomes visible. */
  attach(card: HTMLElement, asset: Asset, apply: (image: PreviewImage) => void): void {
    const cached = this.pool.get(asset.id);
    if (cached) apply(cached);
    // A texture pass that is still pending should paint into this card, not the old element.
    const pending = this.textures.find((task) => task.asset.id === asset.id);
    if (pending) {
      pending.card = card;
      pending.apply = apply;
      if (cached) return;
    }
    if (cached) return;
    // The same asset may still be queued for the card element that was just replaced by a rebuild.
    const queued = this.jobs.find((job) => job.asset.id === asset.id);
    if (queued) {
      queued.card = card;
      queued.apply = apply;
      return;
    }
    const job: Job = { asset, card, apply };
    this.waiting.set(card, job);
    this.observer.observe(card);
  }

  detach(card: HTMLElement): void {
    this.observer.unobserve(card);
    this.waiting.delete(card);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) void this.pump();
  }

  /** Drops every cached preview (a new bundle set was opened). */
  clear(): void {
    for (const image of this.pool.values()) image.bitmap?.close();
    this.pool.clear();
    this.order.length = 0;
    this.jobs.length = 0;
    for (const task of this.textures) task.built.dispose();
    this.textures.length = 0;
    this.done = 0;
    this.total = 0;
    this.texturesStarted = false;
    this.onProgress?.(0, 0);
  }

  private enqueue(job: Job): void {
    const cached = this.pool.get(job.asset.id);
    if (cached) {
      job.apply(cached);
      return;
    }
    if (this.jobs.some((queued) => queued.asset.id === job.asset.id)) return;
    this.jobs.push(job);
    this.total += 1;
    // A new preview means the texture phase waits for a paint again.
    this.texturesStarted = false;
    this.onProgress?.(this.done, this.total);
    void this.pump();
  }

  private drop(card: Element): void {
    const job = this.waiting.get(card);
    if (!job) return;
    const index = this.jobs.findIndex((queued) => queued.asset.id === job.asset.id);
    if (index >= 0) {
      this.jobs.splice(index, 1);
      this.total = Math.max(this.done, this.total - 1);
      this.onProgress?.(this.done, this.total);
    }
    // A model that left before its textures started must not keep its scene; drop the flat preview
    // too, so coming back rebuilds it with textures.
    const texture = this.textures.findIndex((task) => task.card === card);
    if (texture >= 0) {
      const [task] = this.textures.splice(texture, 1);
      task.built.dispose();
      this.remove(task.asset.id);
    }
  }

  private remove(id: string): void {
    const image = this.pool.get(id);
    if (!image) return;
    this.pool.delete(id);
    const index = this.order.indexOf(id);
    if (index >= 0) this.order.splice(index, 1);
    image.bitmap?.close();
  }

  private async pump(): Promise<void> {
    if (this.busy || this.paused) return;
    const job = this.jobs.shift();
    if (job) {
      this.busy = true;
      let image: PreviewImage;
      let texture: { built: BuiltScene; pkg: SceneJSON } | undefined;
      try {
        ({ image, texture } = await produce(this.bridge, job.asset));
      } catch (error) {
        image = { kind: "icon", error: String(error), label: job.asset.type };
      }
      this.busy = false;
      this.done += 1;
      this.put(job.asset.id, image);
      job.apply(image);
      if (texture) {
        this.textures.push({
          asset: job.asset,
          card: job.card,
          apply: job.apply,
          built: texture.built,
          pkg: texture.pkg,
        });
      }
      this.onProgress?.(this.done, this.total);
      void this.pump();
      return;
    }

    // Phase two: every preview exists, so the textures may start.
    if (!this.textures.length) return;
    if (!this.texturesStarted) {
      this.texturesStarted = true;
      await nextPaint();
    }
    const texture = this.textures.shift();
    if (!texture) return;
    this.busy = true;
    try {
      const image = await modelTextures(this.bridge, texture);
      this.put(texture.asset.id, image);
      if (texture.card.isConnected) texture.apply(image);
    } catch {
      // The flat frame stays; the queue continues with the next model.
    }
    this.busy = false;
    void this.pump();
  }

  private put(id: string, image: PreviewImage): void {
    const existing = this.pool.get(id);
    if (existing) {
      // A progressive preview replaces its first frame; the order stays.
      if (existing.bitmap && existing.bitmap !== image.bitmap) existing.bitmap.close();
      this.pool.set(id, image);
      return;
    }
    this.pool.set(id, image);
    this.order.push(id);
    while (this.order.length > this.limit) {
      const oldest = this.order.shift();
      if (oldest === undefined) break;
      const evicted = this.pool.get(oldest);
      this.pool.delete(oldest);
      evicted?.bitmap?.close();
    }
  }
}
