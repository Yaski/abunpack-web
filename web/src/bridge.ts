// The seam between the UI and the WebAssembly core. Everything the page knows about bundles comes
// through this interface; `Session` (in the worker) implements the data side of it.

import type {
  RequestPayload,
  TextureRequest,
  WorkerMessage,
  WorkerRequest,
  WorkerResponse,
} from "./worker";

export type AssetKind = "texture" | "model" | "sprite" | "audio" | "text" | "binary" | "other";

export interface BundleFile {
  /** File name inside the archive (`CAB-…`, `CAB-….resS`, `BuildPlayer-…`). */
  path: string;
  /** True for serialized files (objects live here), false for streams. */
  serialized: boolean;
  /** Objects worth showing in the catalog. */
  assets: number;
}

export interface BundleInfo {
  /** Input file stem, used as the bundle's name in the tree. */
  name: string;
  size: number;
  unityVersion: string;
  files: BundleFile[];
  /** Other bundles of the set this one references (`props` → `base`). */
  dependencies: string[];
  errors: string[];
}

export interface Asset {
  /** Stable identity: `<bundle>/<file>#<path id>`. */
  id: string;
  bundle: string;
  file: string;
  /** Path id as a decimal string: Unity ids exceed the exact range of a JS number. */
  pathId: string;
  /** Object name from the document (`m_Name`) or `<Type> <id>`. */
  name: string;
  /** Unity type from the type tree (`Texture2D`, `AudioClip`, …). */
  type: string;
  kind: AssetKind;
  /** Bytes the object takes in its serialized file. */
  size?: number;
  /** Bytes it takes once decoded (pixels, geometry, PCM samples, text); absent when unknown. */
  decodedSize?: number;
  /** Facts read from the object headers for sorting and the table, never by decoding. */
  meta?: AssetMeta;
}

/**
 * Cheap facts about an asset, all of them read without decoding pixels or geometry: the size and
 * mip count of a texture, the triangles of a mesh, the bones, meshes and textures of a model.
 */
export interface AssetMeta {
  width?: number;
  height?: number;
  mips?: number;
  layers?: number;
  faces?: number;
  format?: string;
  vertices?: number;
  triangles?: number;
  bones?: number;
  meshes?: number;
  textures?: number;
  seconds?: number;
  /** Sprite: pivot, pixels per unit and the physics polygons (in units around the pivot). */
  pivot?: number[];
  pixelsPerUnit?: number;
  physics?: number[][][];
}

export interface OpenResult {
  bundles: BundleInfo[];
  assets: Asset[];
}

/** One step of an `open` request, reported while the set is being read. */
export interface OpenProgress {
  /**
   * `bundles`: an archive starts or finishes; `unpacking`: bytes of the current archive's block;
   * `documents`: a serialized file is being read.
   */
  phase: "bundles" | "unpacking" | "documents";
  done: number;
  total: number;
  /** The bundle being unpacked, empty for the documents phase. */
  detail: string;
}

export type TextureKind = "2d" | "cube" | "array" | "3d" | "cube-array";

/** A texture's layout, without its pixels. */
export interface TextureInfo {
  width: number;
  height: number;
  mips: number;
  layers: number;
  faces: number;
  format: number;
  formatName: string;
  dimension: number;
  kind: TextureKind;
  hdr: boolean;
}

/** Layout of a texture and of the level the viewer asked for. */
export interface TextureLevel {
  width: number;
  height: number;
  mip: number;
  layer: number;
  face: number;
  mips: number;
  layers: number;
  faces: number;
  /** Unity's `TextureFormat` number. */
  format: number;
  formatName: string;
  dimension: number;
  kind: TextureKind;
  hdr: boolean;
  /** RGBA8 rows top-down, or RGBA floats for an HDR format. */
  pixels: Uint8Array | Float32Array;
}

/** A downscaled RGBA8 image for a card. */
export interface TexturePreview {
  width: number;
  height: number;
  mips: number;
  layers: number;
  faces: number;
  format: number;
  formatName: string;
  kind: TextureKind;
  hdr: boolean;
  pixels: Uint8Array;
}

/** A scene/prefab package: JSON plus one binary buffer, which the page turns into Three.js objects. */
export interface ScenePackage {
  json: string;
  bin: ArrayBuffer;
}

export interface AudioClipData {
  name: string;
  codec: string;
  channels: number;
  rate: number;
  frames: number;
  duration: number;
  /** 16-bit PCM WAVE bytes; absent for a codec the build cannot decode. */
  wav?: Uint8Array;
  /** Why the clip cannot play (for example Vorbis in the browser build). */
  error?: string;
}

export interface Bridge {
  /** Reads the selected files; several bundles at once so cross-bundle references resolve. */
  open(files: File[], onProgress?: (progress: OpenProgress) => void): Promise<OpenResult>;
  /** Releases the session: every buffer of the set is dropped and further calls report an error. */
  close(): Promise<void>;
  /** Text of a document (YAML), for the text viewer. */
  document(asset: Asset): Promise<string>;
  /** The text of a text asset, else the document of any other object. */
  text(asset: Asset): Promise<string>;
  /** The layout of a texture, without decoding any level. */
  textureInfo(asset: Asset): Promise<TextureInfo>;
  /** One level of a texture, decoded on demand. */
  texture(asset: Asset, level?: Partial<TextureRequest>): Promise<TextureLevel>;
  /** A small RGBA8 copy of a texture for its card. */
  preview(asset: Asset, max: number): Promise<TexturePreview>;
  /** A model or scene, ready for the Three.js viewer; `images` false leaves textures out. */
  scene(asset: Asset, images?: boolean): Promise<ScenePackage>;
  /** The textures of the same scene, separate from its geometry; `maxSide` caps their mips. */
  sceneImages(asset: Asset, maxSide?: number): Promise<ScenePackage>;
  /** An audio clip; `decode` false reads the metadata only. */
  audio(asset: Asset, decode?: boolean): Promise<AudioClipData>;
}

/** A bridge that runs the wasm session in a worker so the page never blocks. */
class WorkerBridge implements Bridge {
  private readonly pending = new Map<
    number,
    { resolve: (data: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly progress = new Map<number, (progress: OpenProgress) => void>();
  private nextId = 1;
  /** The module that holds the open set, created when one is opened. */
  private worker: Worker | null = null;

  /**
   * A fresh worker means a fresh WebAssembly instance, and therefore a fresh 4 GB of memory: the
   * heap of a module never shrinks, and a trap (an allocation that does not fit) leaves the
   * instance unusable for everything after it.
   */
  private spawn(): Worker {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if ("kind" in message && message.kind === "progress") {
        this.progress.get(message.id)?.({
          phase: message.phase,
          done: message.done,
          total: message.total,
          detail: message.detail,
        });
        return;
      }
      const response = message as WorkerResponse;
      const waiting = this.pending.get(response.id);
      this.pending.delete(response.id);
      this.progress.delete(response.id);
      if (!waiting) return;
      if (response.ok) waiting.resolve(response.data);
      else waiting.reject(new Error(response.error));
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || "the worker failed");
      this.fail(error);
    };
    return worker;
  }

  /** Drops the module and everything it holds. The next request starts from empty memory. */
  private restart(): void {
    this.fail(new Error("the bundle set was closed"));
    this.worker?.terminate();
    this.worker = null;
  }

  private fail(error: Error): void {
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
    this.progress.clear();
  }

  private request<T>(
    payload: RequestPayload,
    transfer: Transferable[] = [],
    onProgress?: (progress: OpenProgress) => void,
  ): Promise<T> {
    this.worker ??= this.spawn();
    return this.post<T>(this.worker, payload, transfer, onProgress);
  }

  private post<T>(
    worker: Worker,
    payload: RequestPayload,
    transfer: Transferable[] = [],
    onProgress?: (progress: OpenProgress) => void,
  ): Promise<T> {
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (data: unknown) => void, reject });
    });
    if (onProgress) this.progress.set(id, onProgress);
    worker.postMessage({ ...payload, id } as WorkerRequest, transfer);
    return promise;
  }

  async open(
    files: File[],
    onProgress?: (progress: OpenProgress) => void,
  ): Promise<OpenResult> {
    const names = files.map((file) => file.name);
    const blobs = await Promise.all(files.map((file) => file.arrayBuffer()));
    // A set is opened in a module of its own: the 4 GB of a 32-bit module then belong to this set
    // alone, and a set that does not fit cannot take the one already on screen with it. The old
    // module is dropped once the new set is ready, and kept if the open fails.
    const next = this.spawn();
    try {
      const result = await this.post<OpenResult>(
        next,
        { op: "open", names, blobs },
        blobs,
        onProgress,
      );
      const previous = this.worker;
      this.worker = next;
      this.fail(new Error("the bundle set was replaced"));
      previous?.terminate();
      return result;
    } catch (error) {
      next.terminate();
      throw error;
    }
  }

  /** Closing a set is dropping its module: a heap that cannot shrink goes away with it. */
  close(): Promise<void> {
    this.restart();
    return Promise.resolve();
  }

  document(asset: Asset): Promise<string> {
    return this.request<string>({
      op: "document",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
    });
  }

  text(asset: Asset): Promise<string> {
    return this.request<string>({
      op: "text",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
    });
  }

  textureInfo(asset: Asset): Promise<TextureInfo> {
    return this.request<TextureInfo>({
      op: "textureInfo",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
    });
  }

  texture(asset: Asset, level: Partial<TextureRequest> = {}): Promise<TextureLevel> {
    return this.request<TextureLevel>({
      op: "texture",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
      mip: level.mip ?? 0,
      layer: level.layer ?? 0,
      face: level.face ?? 0,
    });
  }

  preview(asset: Asset, max: number): Promise<TexturePreview> {
    return this.request<TexturePreview>({
      op: "preview",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
      max,
    });
  }

  async scene(asset: Asset, images = true): Promise<ScenePackage> {
    const result = await this.request<{ json: string; bin: Uint8Array }>({
      op: "scene",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
      images,
    });
    return { json: result.json, bin: result.bin.buffer as ArrayBuffer };
  }

  async sceneImages(asset: Asset, maxSide = 2048): Promise<ScenePackage> {
    const result = await this.request<{ json: string; bin: Uint8Array }>({
      op: "sceneImages",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
      maxSide,
    });
    return { json: result.json, bin: result.bin.buffer as ArrayBuffer };
  }

  audio(asset: Asset, decode = false): Promise<AudioClipData> {
    return this.request<AudioClipData>({
      op: "audio",
      bundle: asset.bundle,
      file: asset.file,
      pathId: asset.pathId,
      decode,
    });
  }
}

/** Creates the worker-backed bridge; the wasm module itself is loaded inside the worker. */
export async function loadBridge(): Promise<Bridge> {
  return new WorkerBridge();
}
