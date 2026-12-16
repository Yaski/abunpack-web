// The texture viewer: a 2D image with zoom and pan, mip/layer/face switching, a rotatable cube for
// cubemaps, and an exposure control for HDR formats.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import type { Asset, Bridge, TextureLevel } from "./bridge";

export interface TextureView {
  dispose(): void;
  summary(): string;
}

const FACE_NAMES = ["+X", "−X", "+Y", "−Y", "+Z", "−Z"];

type ToneMode = "clamp" | "reinhard";

/** A displayable image of a level: 8-bit data, or floats mapped with the exposure setting. */
function displayImage(
  level: TextureLevel,
  exposure: number,
  mode: ToneMode,
): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const width = level.width;
  const height = level.height;
  if (level.pixels instanceof Uint8Array) {
    // The canvas expects the bytes as-is; `ImageData` copies them into its own buffer.
    return { width, height, data: new Uint8ClampedArray(level.pixels) };
  }
  const pixels = level.pixels;
  const factor = Math.pow(2, exposure);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const at = index * 4;
    for (let channel = 0; channel < 3; channel += 1) {
      let value = pixels[at + channel] * factor;
      if (!Number.isFinite(value)) value = 0;
      value = Math.max(0, value);
      if (mode === "reinhard") value = value / (1 + value);
      else value = Math.min(value, 1);
      // Float data is linear; the canvas wants sRGB.
      out[at + channel] = Math.round(Math.pow(value, 1 / 2.2) * 255);
    }
    out[at + 3] = Math.round(Math.min(Math.max(pixels[at + 3], 0), 1) * 255);
  }
  return { width, height, data: out };
}

function drawImageData(
  canvas: HTMLCanvasElement,
  image: { width: number; height: number; data: Uint8ClampedArray },
): void {
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );
}

export async function createTextureView(
  host: HTMLElement,
  bridge: Bridge,
  asset: Asset,
  options: { onCaption?: (text: string) => void; controlsHost?: HTMLElement } = {},
): Promise<TextureView> {
  host.replaceChildren();

  const root = document.createElement("div");
  root.className = "texture-view";
  const stage = document.createElement("div");
  stage.className = "texture-stage";
  const controls = document.createElement("div");
  controls.className = "controls texture-controls";
  // The statistics live in the view header (the caller's caption line), not under the stage.
  const caption = { text: "" };
  const setCaption = (text: string) => {
    caption.text = text;
    options.onCaption?.(text);
  };
  // The controls live in the header row (or above the stage when no host is given).
  (options.controlsHost ?? root).append(controls);
  root.append(stage);
  host.append(root);

  const info = await bridge.textureInfo(asset);
  const state = {
    mip: 0,
    layer: 0,
    face: 0,
    exposure: 0,
    mode: "clamp" as ToneMode,
    smooth: true,
    level: null as TextureLevel | null,
    syncMip: undefined as (() => void) | undefined,
    syncLayer: undefined as (() => void) | undefined,
  };
  let disposed = false;
  let cubeView: {
    render(): void;
    reset(): void;
    dispose(): void;
    selectFace(face: number): void;
    setSmoothing(smooth: boolean): void;
  } | null = null;

  // ── Mip / layer / face selectors ──────────────────────────────────────────────────────────────
  // Dragging the mip slider starts several loads; only the last one may paint.
  let loadToken = 0;
  const reloadWith = async (change: Partial<{ mip: number; layer: number; face: number }>) => {
    Object.assign(state, change);
    const token = ++loadToken;
    try {
      const level = await bridge.texture(asset, {
        mip: state.mip,
        layer: state.layer,
        face: state.face,
      });
      if (token !== loadToken || disposed) return;
      state.level = level;
      await render();
    } catch (error) {
      // Keep the previous level on screen; the caption says why the new one did not load.
      setCaption(`mip ${state.mip} could not be decoded: ${String(error)}`);
    }
  };

  const slider = (
    label: string,
    max: number,
    current: number,
    format: (value: number) => string,
    onChange: (value: number) => void,
  ) => {
    const wrapper = document.createElement("label");
    wrapper.className = "field slider";
    wrapper.append(document.createTextNode(label));
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = String(max);
    input.step = "1";
    input.value = String(current);
    input.setAttribute("aria-label", `${label} level`);
    const readout = document.createElement("span");
    readout.className = "time";
    readout.textContent = format(current);
    input.addEventListener("input", () => {
      const value = Number(input.value);
      readout.textContent = format(value);
      onChange(value);
    });
    wrapper.append(input, readout);
    return { wrapper, sync: (value: number) => {
      input.value = String(value);
      readout.textContent = format(value);
    } };
  };

  const select = (
    label: string,
    values: { value: number; text: string }[],
    current: number,
    onChange: (value: number) => void,
  ) => {
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    wrapper.append(document.createTextNode(label));
    const element = document.createElement("select");
    for (const item of values) {
      const option = document.createElement("option");
      option.value = String(item.value);
      option.textContent = item.text;
      option.selected = item.value === current;
      element.append(option);
    }
    element.addEventListener("change", () => onChange(Number(element.value)));
    wrapper.append(element);
    return wrapper;
  };

  const mips = Math.max(info.mips, 1);
  if (mips > 1) {
    const mip = slider(
      "mip",
      mips - 1,
      state.mip,
      (level) =>
        `${level} · ${Math.max(1, info.width >> level)}×${Math.max(1, info.height >> level)}`,
      (level) => void reloadWith({ mip: level }),
    );
    controls.append(mip.wrapper);
    // The label follows the level even when it changes from elsewhere.
    state.syncMip = () => mip.sync(state.mip);
  }
  const layers = Math.max(info.layers, 1);
  if (layers > 1) {
    const name = info.kind === "3d" ? "slice" : "layer";
    const layer = slider(
      name,
      layers - 1,
      state.layer,
      (value) => `${value} / ${layers - 1}`,
      (value) => void reloadWith({ layer: value }),
    );
    controls.append(layer.wrapper);
    state.syncLayer = () => layer.sync(state.layer);
  }
  if (info.faces > 1 && info.kind !== "cube" && info.kind !== "cube-array") {
    controls.append(
      select(
        "face",
        FACE_NAMES.map((name, face) => ({ value: face, text: name })),
        state.face,
        (face) => void reloadWith({ face }),
      ),
    );
  }

  // ── HDR exposure ──────────────────────────────────────────────────────────────────────────────
  const exposure = document.createElement("label");
  exposure.className = "field";
  exposure.append(document.createTextNode("exposure"));
  const exposureInput = document.createElement("input");
  exposureInput.type = "range";
  exposureInput.min = "-6";
  exposureInput.max = "6";
  exposureInput.step = "0.1";
  exposureInput.value = "0";
  exposureInput.setAttribute("aria-label", "Exposure in EV");
  const exposureValue = document.createElement("span");
  exposureValue.className = "time";
  exposureValue.textContent = "0.0 EV";
  exposure.append(exposureInput, exposureValue);
  exposureInput.addEventListener("input", () => {
    state.exposure = Number(exposureInput.value);
    exposureValue.textContent = `${state.exposure.toFixed(1)} EV`;
    void render();
  });
  const modeSelect = document.createElement("select");
  modeSelect.setAttribute("aria-label", "Tone mapping");
  for (const [value, text] of [
    ["clamp", "clamp"],
    ["reinhard", "Reinhard"],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    modeSelect.append(option);
  }
  modeSelect.addEventListener("change", () => {
    state.mode = modeSelect.value as ToneMode;
    void render();
  });
  const resetExposure = document.createElement("button");
  resetExposure.type = "button";
  resetExposure.textContent = "reset exposure";
  resetExposure.addEventListener("click", () => {
    state.exposure = 0;
    state.mode = "clamp";
    exposureInput.value = "0";
    exposureValue.textContent = "0.0 EV";
    modeSelect.value = "clamp";
    void render();
  });
  if (info.hdr) {
    controls.append(exposure, modeSelect, resetExposure);
  }

  // ── 2D image with zoom and pan ────────────────────────────────────────────────────────────────
  const pan = document.createElement("div");
  pan.className = "pan";
  const canvas = document.createElement("canvas");
  canvas.className = "texture-canvas";
  pan.append(canvas);
  // Zoom is screen pixels per texel of mip 0: a smaller mip is scaled up to the same display size,
  // so switching levels sharpens the image without moving it.
  const base = { width: Math.max(1, info.width), height: Math.max(1, info.height) };
  const view = { baseScale: 1, x: 0, y: 0, fitted: false };
  const applyView = () => {
    canvas.style.width = `${base.width * view.baseScale}px`;
    canvas.style.height = `${base.height * view.baseScale}px`;
    canvas.style.transform = `translate(${view.x}px, ${view.y}px)`;
  };
  const fit = () => {
    const stageWidth = stage.clientWidth || 640;
    const stageHeight = stage.clientHeight || 420;
    const scale = Math.min(stageWidth / base.width, stageHeight / base.height, 64);
    view.baseScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    view.x = (stageWidth - base.width * view.baseScale) / 2;
    view.y = (stageHeight - base.height * view.baseScale) / 2;
    view.fitted = true;
    applyView();
  };
  stage.append(pan);

  const zoomBy = (factor: number, atX: number, atY: number) => {
    const next = Math.min(Math.max(view.baseScale * factor, 0.005), 128);
    const ratio = next / view.baseScale;
    view.x = atX - (atX - view.x) * ratio;
    view.y = atY - (atY - view.y) * ratio;
    view.baseScale = next;
    applyView();
  };
  stage.addEventListener(
    "wheel",
    (event) => {
      // The cube stage scrolls the page; the image stage zooms.
      if (cubeView) return;
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      zoomBy(
        Math.exp(-event.deltaY * 0.0015),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    },
    { passive: false },
  );
  let dragging: { x: number; y: number } | null = null;
  stage.addEventListener("pointerdown", (event) => {
    if (cubeView) return;
    dragging = { x: event.clientX - view.x, y: event.clientY - view.y };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener("pointermove", (event) => {
    if (!dragging || cubeView) return;
    view.x = event.clientX - dragging.x;
    view.y = event.clientY - dragging.y;
    applyView();
  });
  stage.addEventListener("pointerup", () => {
    dragging = null;
  });
  const applySmoothing = () => {
    root.dataset.smooth = state.smooth ? "on" : "off";
    cubeView?.setSmoothing(state.smooth);
  };
  const smoothButton = document.createElement("button");
  smoothButton.type = "button";
  smoothButton.textContent = "smooth";
  smoothButton.setAttribute("aria-pressed", String(state.smooth));
  smoothButton.setAttribute("aria-label", "Smoothing");
  smoothButton.title = "Interpolate texels (off shows them sharply)";
  smoothButton.addEventListener("click", () => {
    state.smooth = !state.smooth;
    smoothButton.setAttribute("aria-pressed", String(state.smooth));
    applySmoothing();
  });
  controls.append(smoothButton);
  applySmoothing();

  const fitButton = document.createElement("button");
  fitButton.type = "button";
  fitButton.textContent = "fit";
  fitButton.addEventListener("click", () => {
    if (cubeView) cubeView.reset();
    else fit();
  });
  controls.append(fitButton);

  // ── Cube ──────────────────────────────────────────────────────────────────────────────────────
  const buildCube = () => {
    const holder = document.createElement("div");
    holder.className = "cube-stage";
    const faceRow = document.createElement("div");
    faceRow.className = "face-row";
    pan.replaceWith(holder);
    stage.append(holder);
    controls.append(faceRow);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    holder.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111318);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(2.6, 2, 2.6);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.enablePan = false;
    const materials: THREE.MeshBasicMaterial[] = [];
    const textures: THREE.Texture[] = [];
    const cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), materials);
    scene.add(cube);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2.5));
    const light = new THREE.DirectionalLight(0xffffff, 1.4);
    light.position.set(3, 4, 2);
    scene.add(light);

    const resize = () => {
      const width = holder.clientWidth || 480;
      const height = holder.clientHeight || 360;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    new ResizeObserver(resize).observe(holder);
    resize();
    let running = true;
    const dispose = () => {
      running = false;
      orbit.dispose();
      cube.geometry.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
      // Detach the canvas first and let the frame that removes it be committed: a context lost
      // while the surface is still on screen can be painted white for a moment.
      renderer.domElement.style.visibility = "hidden";
      renderer.domElement.remove();
      renderer.dispose();
      window.setTimeout(() => renderer.forceContextLoss(), 400);
    };

    const update = async () => {
      const faces = await Promise.all(
        FACE_NAMES.map((_, face) =>
          bridge.texture(asset, { mip: state.mip, layer: state.layer, face }),
        ),
      );
      for (const material of materials) material.dispose();
      materials.length = 0;
      for (const texture of textures) texture.dispose();
      textures.length = 0;
      faceRow.replaceChildren();
      faces.forEach((level, face) => {
        const image = displayImage(level, state.exposure, state.mode);
        const texture = new THREE.DataTexture(
          new Uint8Array(image.data),
          image.width,
          image.height,
          THREE.RGBAFormat,
        );
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        texture.needsUpdate = true;
        textures.push(texture);
        const filter = state.smooth ? THREE.LinearFilter : THREE.NearestFilter;
        texture.minFilter = filter;
        texture.magFilter = filter;
        const material = new THREE.MeshBasicMaterial({ map: texture });
        materials.push(material);

        const button = document.createElement("button");
        button.type = "button";
        button.className = "face";
        button.title = `Face ${FACE_NAMES[face]}`;
        const thumbnail = document.createElement("canvas");
        drawImageData(thumbnail, image);
        const label = document.createElement("span");
        label.textContent = FACE_NAMES[face];
        button.append(thumbnail, label);
        button.addEventListener("click", () => selectFace(face));
        faceRow.append(button);
      });
      cube.material = materials;
      renderer.render(scene, camera);
    };

    const setSmoothing = (smooth: boolean) => {
      const filter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
      for (const texture of textures) {
        texture.minFilter = filter;
        texture.magFilter = filter;
        texture.needsUpdate = true;
      }
      renderer.render(scene, camera);
    };

    const selectFace = (face: number, moveCamera = true) => {
      const positions = [
        [3, 0, 0],
        [-3, 0, 0],
        [0, 3, 0],
        [0, -3, 0],
        [0, 0, 3],
        [0, 0, -3],
      ];
      if (moveCamera) {
        const [x, y, z] = positions[face];
        camera.position.set(x, y, z);
        orbit.target.set(0, 0, 0);
        orbit.update();
      }
      renderer.render(scene, camera);
      updateCaption(`face ${FACE_NAMES[face]}`);
      for (const [index, button] of [...faceRow.children].entries()) {
        button.classList.toggle("selected", index === face);
      }
    };

    const loop = () => {
      if (!running) return;
      orbit.update();
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);

    return {
      refresh() {
        // Switching a mip or layer keeps the three-quarter view; a face button moves the camera.
        return update().then(() => selectFace(state.face, false));
      },
      reset() {
        camera.position.set(2.4, 1.8, 2.4);
        orbit.target.set(0, 0, 0);
        orbit.update();
      },
      selectFace: (face: number) => selectFace(face, true),
      setSmoothing,
      dispose() {
        running = false;
        dispose();
        holder.remove();
        faceRow.remove();
      },
    };
  };

  // ── Caption ──────────────────────────────────────────────────────────────────────────────────
  const updateCaption = (extra?: string) => {
    const level = state.level;
    if (!level) return;
    if (level.kind === "cube" || level.kind === "cube-array") {
      // The face row already names the faces; a caption on the right only repeats it.
      setCaption("");
      state.syncMip?.();
      state.syncLayer?.();
      return;
    }
    const parts = [
      `${level.width} × ${level.height}`,
      level.formatName,
      `${level.mips} mip${level.mips === 1 ? "" : "s"}`,
    ];
    if (level.layers > 1) parts.push(`${level.layers} layers`);
    if (level.faces > 1) parts.push("6 faces");
    if (level.hdr) parts.push("HDR");
    if (extra) parts.push(extra);
    setCaption(parts.join(" · "));
    state.syncMip?.();
    state.syncLayer?.();
  };

  // ── Render ───────────────────────────────────────────────────────────────────────────────────
  const render = async () => {
    const level = state.level;
    if (!level) return;
    const kind = level.kind;
    if (kind === "cube" || kind === "cube-array") {
      if (!cubeView) {
        const cube = buildCube();
        cube.setSmoothing(state.smooth);
        cubeView = {
          render: () => cube.refresh(),
          reset: () => cube.reset(),
          dispose: () => cube.dispose(),
          selectFace: (face) => cube.selectFace(face),
          setSmoothing: (smooth) => cube.setSmoothing(smooth),
        };
      }
      await cubeView.render();
      return;
    }
    const image = displayImage(level, state.exposure, state.mode);
    drawImageData(canvas, image);
    // The display size comes from mip 0, so changing mips never moves or rescales the view.
    if (view.fitted) applyView();
    else fit();
    const extra =
      level.layers > 1
        ? `${level.kind === "3d" ? "slice" : "layer"} ${level.layer}`
        : undefined;
    updateCaption(extra);
  };

  // The stage was sized after the first render; a resize keeps the image fitted.
  const resizeObserver = new ResizeObserver(() => {
    if (!cubeView) fit();
  });
  resizeObserver.observe(stage);

  // A big texture is shown from a small mip at once and then refined toward the mip that covers
  // the stage; mip 0 of an 8K texture is only decoded when the user selects it.
  const stageWidth = Math.max(stage.clientWidth, 640);
  const stageHeight = Math.max(stage.clientHeight, 480);
  const stageTarget = Math.min(
    4096,
    Math.max(stageWidth, stageHeight) * Math.min(window.devicePixelRatio || 1, 2),
  );
  const fittingMip = (side: number) => {
    let mip = 0;
    while (
      mip + 1 < info.mips &&
      Math.max(1, info.width >> (mip + 1), info.height >> (mip + 1)) >= side
    ) {
      mip += 1;
    }
    return mip;
  };
  const targetMip = fittingMip(stageTarget);
  const cubeKind = info.kind === "cube" || info.kind === "cube-array";
  const startMip = cubeKind ? targetMip : Math.max(targetMip, fittingMip(128));
  state.mip = startMip;
  try {
    state.level = await bridge.texture(asset, { mip: startMip, layer: 0, face: 0 });
  } catch {
    // Fall back to the smallest level the texture has.
    state.mip = Math.max(0, info.mips - 1);
    state.level = await bridge.texture(asset, { mip: state.mip, layer: 0, face: 0 });
  }
  await render();

  if (!cubeKind && startMip > targetMip) {
    const token = loadToken;
    void (async () => {
      for (let mip = startMip - 1; mip >= targetMip; mip -= 1) {
        if (disposed || token !== loadToken) return;
        try {
          const level = await bridge.texture(asset, {
            mip,
            layer: state.layer,
            face: state.face,
          });
          if (disposed || token !== loadToken) return;
          state.mip = mip;
          state.level = level;
          await render();
        } catch {
          // Keep the last sharp level; a manual selection can still try it.
          return;
        }
      }
    })();
  }

  return {
    dispose() {
      disposed = true;
      resizeObserver.disconnect();
      cubeView?.dispose();
      controls.remove();
      root.remove();
    },
    summary() {
      return caption.text;
    },
  };
}
