// Messages between the page and the worker that owns the wasm `Session`.
//
// The bridge sends `{ id, op, … }` and receives `{ id, ok, data | error }`; ids let several requests
// be in flight (for example a document while another is still reading). Buffers the page can own
// outright (pixels, scene buffers, WAV) are transferred, not copied.
import init, { Session } from "../wasm/abunpack_wasm";

export interface TextureRequest {
  mip: number;
  layer: number;
  face: number;
}

export type RequestPayload =
  | { op: "open"; names: string[]; blobs: ArrayBuffer[] }
  | { op: "document"; bundle: string; file: string; pathId: string }
  | { op: "text"; bundle: string; file: string; pathId: string }
  | ({ op: "texture"; bundle: string; file: string; pathId: string } & TextureRequest)
  | { op: "preview"; bundle: string; file: string; pathId: string; max: number }
  | { op: "textureInfo"; bundle: string; file: string; pathId: string }
  | { op: "scene"; bundle: string; file: string; pathId: string; images: boolean }
  | { op: "sceneImages"; bundle: string; file: string; pathId: string; maxSide: number }
  | { op: "audio"; bundle: string; file: string; pathId: string; decode: boolean };

export type WorkerRequest = RequestPayload & { id: number };

interface LevelObject {
  width: number;
  height: number;
  mip: number;
  layer: number;
  face: number;
  mips: number;
  layers: number;
  faces: number;
  format: number;
  formatName: string;
  dimension: number;
  kind: string;
  hdr: boolean;
  pixels: Uint8Array | Float32Array;
}

interface PreviewObject {
  width: number;
  height: number;
  mips: number;
  layers: number;
  faces: number;
  format: number;
  formatName: string;
  kind: string;
  hdr: boolean;
  pixels: Uint8Array;
}

interface SceneObject {
  json: string;
  bin: Uint8Array;
}

interface AudioObject {
  wav?: Uint8Array;
}

export type WorkerResponse =
  | { id: number; ok: true; data: unknown; transfer?: Transferable[] }
  | { id: number; ok: false; error: string };

/** Progress of an `open` request: which phase, how many steps done out of the total. */
export interface WorkerProgress {
  kind: "progress";
  id: number;
  phase: "bundles" | "unpacking" | "documents";
  done: number;
  total: number;
  detail: string;
}

export type WorkerMessage = WorkerResponse | WorkerProgress;

let session: Session | null = null;
let ready: Promise<void> | null = null;

function ensureReady(): Promise<void> {
  ready ??= init().then(() => undefined);
  return ready;
}

function reply(response: WorkerResponse): void {
  const transfer = response.ok ? (response.transfer ?? []) : [];
  (self as unknown as Worker).postMessage(response, transfer);
}

/** The buffer of a typed array, so it can be transferred instead of copied. */
function bufferOf(view: Uint8Array | Float32Array): ArrayBuffer {
  return view.buffer as unknown as ArrayBuffer;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  try {
    await ensureReady();
    switch (request.op) {
      case "open": {
        const progress = (
          phase: "bundles" | "documents",
          done: number,
          total: number,
          detail: string,
        ) => {
          (self as unknown as Worker).postMessage({
            kind: "progress",
            id: request.id,
            phase,
            done,
            total,
            detail,
          } satisfies WorkerProgress);
        };
        // The previous set is released before the new one allocates: the module's heap is one
        // address space, and holding both sets while the second is built is what makes a large
        // pair trap. A trap that still happens leaves no session to read from.
        session?.free();
        session = null;
        const opened = new Session(
          request.names,
          request.blobs.map((blob) => new Uint8Array(blob)),
          progress,
        );
        session = opened;
        const bundles = JSON.parse(session.bundles());
        const assets = JSON.parse(session.assets());
        reply({ id: request.id, ok: true, data: { bundles, assets } });
        break;
      }
      case "document": {
        if (!session) throw new Error("no bundle set is open");
        reply({
          id: request.id,
          ok: true,
          data: session.document(request.bundle, request.file, request.pathId),
        });
        break;
      }
      case "text": {
        if (!session) throw new Error("no bundle set is open");
        reply({
          id: request.id,
          ok: true,
          data: session.text(request.bundle, request.file, request.pathId),
        });
        break;
      }
      case "textureInfo": {
        if (!session) throw new Error("no bundle set is open");
        reply({
          id: request.id,
          ok: true,
          data: JSON.parse(session.texture_info(request.bundle, request.file, request.pathId)),
        });
        break;
      }
      case "texture": {
        if (!session) throw new Error("no bundle set is open");
        const level = session.texture(
          request.bundle,
          request.file,
          request.pathId,
          request.mip,
          request.layer,
          request.face,
        ) as unknown as LevelObject;
        const pixels = level.pixels;
        reply({
          id: request.id,
          ok: true,
          data: { ...level, pixels },
          transfer: [bufferOf(pixels)],
        });
        break;
      }
      case "preview": {
        if (!session) throw new Error("no bundle set is open");
        const preview = session.preview(
          request.bundle,
          request.file,
          request.pathId,
          request.max,
        ) as unknown as PreviewObject;
        const pixels = preview.pixels;
        reply({
          id: request.id,
          ok: true,
          data: { ...preview, pixels },
          transfer: [bufferOf(pixels)],
        });
        break;
      }
      case "scene":
      case "sceneImages": {
        if (!session) throw new Error("no bundle set is open");
        const scene = (
          request.op === "scene"
            ? session.scene(request.bundle, request.file, request.pathId, request.images)
            : session.scene_images(
                request.bundle,
                request.file,
                request.pathId,
                request.maxSide,
              )
        ) as unknown as SceneObject;
        const bin = scene.bin;
        reply({
          id: request.id,
          ok: true,
          data: { json: scene.json, bin },
          transfer: [bufferOf(bin)],
        });
        break;
      }
      case "audio": {
        if (!session) throw new Error("no bundle set is open");
        const clip = session.audio(
          request.bundle,
          request.file,
          request.pathId,
        ) as unknown as AudioObject;
        const wav = clip.wav;
        const transfer: Transferable[] = [];
        if (wav) {
          // A metadata-only request (a card preview) drops the samples right away.
          if (request.decode) transfer.push(bufferOf(wav));
        }
        reply({
          id: request.id,
          ok: true,
          data: request.decode ? { ...clip, wav } : { ...clip, wav: undefined },
          transfer,
        });
        break;
      }
    }
  } catch (error) {
    // A trap (out of memory) aborts the module itself: every later call would trap too, so the
    // bridge replaces this worker.
    if (error instanceof WebAssembly.RuntimeError) session = null;
    reply({ id: request.id, ok: false, error: describeError(error) });
  }
};

/**
 * A trap is not an ordinary error: the module aborted, most often because an allocation could not
 * be met in the 4 GB a 32-bit WebAssembly module may address. Say so, instead of passing on the
 * "RuntimeError: unreachable" that trips up whoever reads it.
 */
function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const trap =
    error instanceof WebAssembly.RuntimeError ||
    /unreachable|out of memory|memory allocation of/i.test(text);
  if (trap) {
    return (
      "the set does not fit in the browser's WebAssembly memory (4 GB): " +
      "open fewer bundles at once, a large LZMA bundle needs its whole unpacked content in memory"
    );
  }
  return String(error);
}
