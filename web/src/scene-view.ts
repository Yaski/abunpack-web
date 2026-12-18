// The Three.js scene viewer: orbit camera, framed by the content bounds, with grid, axes,
// wireframe and the clip controls of the generic animations the core decodes.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import type { Asset, Bridge } from "./bridge";
import { applyImages, buildScene, type SceneJSON } from "./scene-package";

export interface SceneView {
  /** Removes the renderer, the controls and every GPU resource. */
  dispose(): void;
  /** A one-line note for the detail header (`3 meshes · 1 clip`). */
  summary(): string;
}

interface ClipPlayer {
  mixer: THREE.AnimationMixer;
  action: THREE.AnimationAction | null;
  duration: number;
}

export async function createSceneView(
  host: HTMLElement,
  bridge: Bridge,
  asset: Asset,
  options: { controlsHost?: HTMLElement } = {},
): Promise<SceneView> {
  host.replaceChildren();
  const stage = document.createElement("div");
  stage.className = "scene-stage";
  const overlay = document.createElement("div");
  overlay.className = "scene-overlay";
  const note = document.createElement("div");
  note.className = "scene-note";
  stage.append(overlay, note);
  const bar = document.createElement("div");
  bar.className = "anim-bar";
  bar.hidden = true;
  host.append(stage, bar);

  // Geometry first: the model appears while its textures are still being decoded.
  const geometry = await bridge.scene(asset, false);
  const json = JSON.parse(geometry.json) as SceneJSON;
  const built = buildScene(json, geometry.bin);

  let lodControls: HTMLElement | null = null;
  if (built.lodCount > 1) {
    const last = built.lodCount - 1;
    lodControls = document.createElement("div");
    lodControls.className = "controls scene-controls";
    const wrapper = document.createElement("label");
    wrapper.className = "field slider";
    wrapper.append(document.createTextNode("lod"));
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = String(last);
    input.step = "1";
    input.value = "0";
    input.setAttribute("aria-label", "LOD level");
    const readout = document.createElement("span");
    readout.className = "time";
    const show = (level: number) => {
      input.value = String(level);
      readout.textContent = `${level} / ${last}`;
      built.setLod(level);
    };
    input.addEventListener("input", () => show(Number(input.value)));
    wrapper.append(input, readout);
    lodControls.append(wrapper);
    show(0);
    (options.controlsHost ?? host).append(lodControls);
  }

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  stage.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14161a);
  scene.add(built.root);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 10000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = true;

  const hemisphere = new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 2.2);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(3, 5, 4);
  const fill = new THREE.DirectionalLight(0xbdd2ff, 0.8);
  fill.position.set(-4, 2, -3);
  scene.add(hemisphere, key, fill);

  const axes = new THREE.AxesHelper(1);
  const grid = new THREE.GridHelper(10, 10, 0x3c4452, 0x262b33);
  scene.add(axes, grid);

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  const frame = () => {
    built.bounds?.getSize(size);
    built.bounds?.getCenter(center);
    const radius = Math.max(size.length() / 2, 0.05);
    const distance = (radius / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) * 1.15;
    camera.position
      .copy(center)
      .add(new THREE.Vector3(0.7, 0.55, 0.7).normalize().multiplyScalar(distance));
    camera.near = Math.max(radius / 200, 0.001);
    camera.far = radius * 200 + 100;
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
    const scale = Math.max(radius * 4, 1);
    grid.scale.setScalar(scale / 10);
    grid.position.set(center.x, built.bounds?.min.y ?? 0, center.z);
    axes.scale.setScalar(Math.max(radius / 2, 0.5));
  };
  frame();

  const resize = () => {
    const width = stage.clientWidth || 640;
    const height = stage.clientHeight || 420;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(stage);

  // ── View options ──────────────────────────────────────────────────────────────────────────────
  const toggle = (label: string, pressed: boolean, onChange: (on: boolean) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-pressed", String(pressed));
    button.addEventListener("click", () => {
      const on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      onChange(on);
    });
    return button;
  };
  const wireframe = toggle("wireframe", false, (on) => {
    built.root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        (material as THREE.MeshStandardMaterial).wireframe = on;
      }
    });
  });
  const showGrid = toggle("grid", true, (on) => {
    grid.visible = on;
  });
  const showAxes = toggle("axes", true, (on) => {
    axes.visible = on;
  });
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "reset camera";
  reset.addEventListener("click", frame);
  overlay.append(wireframe, showGrid, showAxes, reset);

  // ── Node lines and origins ─────────────────────────────────────────────────────────────────
  // A line runs from a node's origin to its parent's, which makes the hierarchy of any model —
  // skeleton or not — visible; an origin is three short axes whose world size follows the camera
  // distance, so it keeps the same size on screen. Both are drawn as screen-space-width lines:
  // WebGL draws a plain line one pixel wide whatever `linewidth` says.
  const nodes = built.nodes;
  // One object has no parent link to draw, so a single-node model only offers its origin.
  type NodeMode = "off" | "lines" | "origins";
  const nodeModes: readonly NodeMode[] =
    nodes.length > 1 ? ["off", "lines", "origins"] : ["off", "origins"];
  // An animated object opens with its lines on: watching them move is the point of the overlay.
  let nodeMode: NodeMode = built.clips.length && nodes.length > 1 ? "lines" : "off";

  interface FatLines {
    /** The bright line, plus the wider dark copy under it inside the same layer. */
    lines: LineSegments2;
    layer: THREE.Group;
    values: Float32Array;
    setVisible(visible: boolean): void;
  }

  const pixelRatio = renderer.getPixelRatio();
  const lineMaterial = (options: { color?: number; vertexColors?: boolean }) =>
    new LineMaterial({
      linewidth: 2 * pixelRatio,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      ...options,
    });
  // A wider dark line under the bright one keeps it readable over a textured model.
  const haloMaterial = () =>
    new LineMaterial({
      color: 0x090c10,
      linewidth: 4.5 * pixelRatio,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.75,
    });

  const fatLines = (segments: number, material: LineMaterial): FatLines => {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(new Float32Array(segments * 6));
    const halo = new LineSegments2(geometry, haloMaterial());
    const lines = new LineSegments2(geometry, material);
    halo.renderOrder = 20;
    lines.renderOrder = 21;
    const layer = new THREE.Group();
    // The buffer is filled per frame, so a bounding sphere from creation would cull the overlay.
    halo.frustumCulled = false;
    lines.frustumCulled = false;
    layer.add(halo, lines);
    layer.visible = false;
    scene.add(layer);
    const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    return {
      lines,
      layer,
      values: start.data.array as Float32Array,
      setVisible(visible: boolean) {
        layer.visible = visible;
      },
    };
  };

  let linkLines: FatLines | null = null;
  let originLines: FatLines | null = null;
  if (nodes.length) {
    linkLines =
      nodes.length > 1 ? fatLines(nodes.length, lineMaterial({ color: 0x4fdcff })) : null;
    originLines = fatLines(nodes.length * 3, lineMaterial({ vertexColors: true }));

    // One red, one green and one blue axis per node; the colours never change.
    const colors = new Float32Array(nodes.length * 18);
    const axesColors = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    for (let index = 0; index < nodes.length; index += 1) {
      axesColors.forEach((color, axis) => {
        for (let vertex = 0; vertex < 2; vertex += 1) {
          const at = index * 18 + axis * 6 + vertex * 3;
          colors[at] = color[0];
          colors[at + 1] = color[1];
          colors[at + 2] = color[2];
        }
      });
    }
    originLines.lines.geometry.setColors(colors);
  }

  const world = new THREE.Vector3();
  const parentWorld = new THREE.Vector3();

  /** Uploads the segment buffer the geometry already owns; no allocation per frame. */
  const markDirty = (overlay: FatLines) => {
    const start = overlay.lines.geometry.getAttribute(
      "instanceStart",
    ) as THREE.InterleavedBufferAttribute;
    start.data.needsUpdate = true;
  };

  const updateNodes = () => {
    const links = linkLines?.layer.visible === true;
    const origins = originLines?.layer.visible === true;
    if (!links && !origins) return;
    built.root.updateMatrixWorld(true);
    const height = stage.clientHeight || 1;
    // World units per pixel at distance 1, for a constant on-screen size.
    const perPixel = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / height;
    nodes.forEach((node, index) => {
      node.getWorldPosition(world);
      if (links && linkLines) {
        // The length of the line is the distance from the node's origin to its parent's.
        if (node.parent) node.parent.getWorldPosition(parentWorld);
        else parentWorld.copy(world);
        const at = index * 6;
        linkLines.values[at] = world.x;
        linkLines.values[at + 1] = world.y;
        linkLines.values[at + 2] = world.z;
        linkLines.values[at + 3] = parentWorld.x;
        linkLines.values[at + 4] = parentWorld.y;
        linkLines.values[at + 5] = parentWorld.z;
      }
      if (origins && originLines) {
        const size = camera.position.distanceTo(world) * perPixel * 9;
        const at = index * 18;
        originLines.values[at] = world.x + size;
        originLines.values[at + 1] = world.y;
        originLines.values[at + 2] = world.z;
        originLines.values[at + 3] = world.x - size;
        originLines.values[at + 4] = world.y;
        originLines.values[at + 5] = world.z;
        originLines.values[at + 6] = world.x;
        originLines.values[at + 7] = world.y + size;
        originLines.values[at + 8] = world.z;
        originLines.values[at + 9] = world.x;
        originLines.values[at + 10] = world.y - size;
        originLines.values[at + 11] = world.z;
        originLines.values[at + 12] = world.x;
        originLines.values[at + 13] = world.y;
        originLines.values[at + 14] = world.z + size;
        originLines.values[at + 15] = world.x;
        originLines.values[at + 16] = world.y;
        originLines.values[at + 17] = world.z - size;
      }
    });
    if (links && linkLines) markDirty(linkLines);
    if (origins && originLines) markDirty(originLines);
  };

  const applyNodeMode = () => {
    linkLines?.setVisible(nodeMode === "lines");
    originLines?.setVisible(nodeMode === "origins");
    nodeButton.textContent = `nodes: ${nodeMode}`;
    nodeButton.setAttribute("aria-pressed", String(nodeMode !== "off"));
    updateNodes();
  };
  const nodeButton = document.createElement("button");
  nodeButton.type = "button";
  nodeButton.title =
    "Lines join every node to its parent; origins are axis crosses, the same size on screen";
  nodeButton.addEventListener("click", () => {
    const index = nodeModes.indexOf(nodeMode);
    nodeMode = nodeModes[(index + 1) % nodeModes.length];
    applyNodeMode();
  });
  if (nodes.length) {
    overlay.append(nodeButton);
    applyNodeMode();
  }

  // ── Animation ─────────────────────────────────────────────────────────────────────────────────
  let player: ClipPlayer | null = null;
  let timeLabel: HTMLSpanElement | null = null;
  let phaseSlider: HTMLInputElement | null = null;
  const playerOf = (clip: THREE.AnimationClip): ClipPlayer => {
    const mixer = new THREE.AnimationMixer(built.root);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    return { mixer, action, duration: clip.duration };
  };
  if (built.clips.length) {
    const select = document.createElement("select");
    select.className = "clip";
    select.setAttribute("aria-label", "Animation clip");
    for (const clip of built.clips) {
      const option = document.createElement("option");
      option.value = clip.name;
      option.textContent = clip.name;
      select.append(option);
    }
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play";
    play.textContent = "▶";
    play.setAttribute("aria-label", "Play");
    const loop = document.createElement("input");
    loop.type = "checkbox";
    loop.checked = true;
    loop.setAttribute("aria-label", "Loop");
    const loopLabel = document.createElement("label");
    loopLabel.className = "loop";
    loopLabel.append(loop, document.createTextNode("loop"));
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1000";
    slider.value = "0";
    slider.step = "1";
    slider.setAttribute("aria-label", "Animation phase");
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = "0.00 / 0.00 s";
    phaseSlider = slider;
    timeLabel = time;

    const readout = () => {
      if (!player) return;
      const current = player.action?.time ?? 0;
      time.textContent = `${current.toFixed(2)} / ${player.duration.toFixed(2)} s`;
      slider.value = String(Math.round((current / Math.max(player.duration, 0.001)) * 1000));
    };
    const bind = (name: string) => {
      player?.mixer.stopAllAction();
      const clip = built.clips.find((entry) => entry.name === name) ?? built.clips[0];
      player = playerOf(clip);
      player.action?.play();
      if (player.action) player.action.paused = false;
      play.textContent = "❚❚";
      play.setAttribute("aria-label", "Pause");
      readout();
    };
    select.addEventListener("change", () => bind(select.value));
    play.addEventListener("click", () => {
      if (!player?.action) return;
      if (player.action.paused) {
        player.action.paused = false;
        play.textContent = "❚❚";
        play.setAttribute("aria-label", "Pause");
      } else {
        player.action.paused = true;
        play.textContent = "▶";
        play.setAttribute("aria-label", "Play");
      }
    });
    slider.addEventListener("input", () => {
      if (!player?.action) return;
      player.action.paused = true;
      play.textContent = "▶";
      play.setAttribute("aria-label", "Play");
      player.action.time = (Number(slider.value) / 1000) * player.duration;
      player.mixer.update(0);
      readout();
    });
    loop.addEventListener("change", () => {
      player?.action?.setLoop(loop.checked ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    });
    bar.append(select, play, loopLabel, slider, time);
    bar.hidden = false;
    bind(built.clips[0].name);

    if (built.unsupported.length) {
      const list = document.createElement("div");
      list.className = "unsupported";
      list.textContent = built.unsupported
        .map((clip) => `${clip.name}: ${clip.reason}`)
        .join(" · ");
      bar.append(list);
    }
  } else if (built.unsupported.length) {
    const list = document.createElement("div");
    list.className = "unsupported";
    list.textContent = built.unsupported
      .map((clip) => `${clip.name}: ${clip.reason}`)
      .join(" · ");
    bar.append(list);
    bar.hidden = false;
  }

  if (built.meshes === 0) {
    note.textContent = "This scene holds no geometry (only empty nodes).";
  } else if (built.errors.length) {
    note.textContent = built.errors.join(" · ");
  }

  // The textures arrive separately and are attached to the materials already in the scene.
  let disposed = false;
  void (async () => {
    try {
      const images = await bridge.sceneImages(asset);
      if (disposed) return;
      applyImages(built, JSON.parse(images.json) as SceneJSON, images.bin);
    } catch {
      // Flat factors stay; the error, if any, is already part of the package's report.
    }
  })();

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const delta = clock.getDelta();
    if (player?.action && !player.action.paused) {
      player.mixer.update(delta);
      const current = player.action.time;
      if (timeLabel) {
        timeLabel.textContent = `${current.toFixed(2)} / ${player.duration.toFixed(2)} s`;
      }
      if (phaseSlider) {
        phaseSlider.value = String(
          Math.round((current / Math.max(player.duration, 0.001)) * 1000),
        );
      }
    }
    updateNodes();
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    dispose() {
      disposed = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      controls.dispose();
      player?.mixer.stopAllAction();
      for (const overlay of [linkLines, originLines]) {
        if (!overlay) continue;
        scene.remove(overlay.layer);
        const geometries = new Set<LineSegmentsGeometry>();
        for (const line of overlay.layer.children as LineSegments2[]) {
          geometries.add(line.geometry);
          line.material.dispose();
        }
        for (const geometry of geometries) geometry.dispose();
      }
      built.dispose();
      // A WebGL surface that is torn down while it is still on screen can be composited as a white
      // frame, so the canvas gets one last dark frame, leaves the page, and only then loses its
      // context — after the removal has been committed, never in the same task.
      renderer.setClearColor(0x14161a, 1);
      renderer.clear();
      renderer.domElement.style.visibility = "hidden";
      renderer.domElement.remove();
      lodControls?.remove();
      stage.remove();
      bar.remove();
      renderer.dispose();
      // The context goes last and late: losing it while the surface is still being composited is
      // what turns a model view white for a moment in some browsers.
      window.setTimeout(() => renderer.forceContextLoss(), 400);
    },
    summary() {
      const parts = [`${built.meshes} mesh${built.meshes === 1 ? "" : "es"}`];
      if (built.clips.length) {
        parts.push(`${built.clips.length} clip${built.clips.length === 1 ? "" : "s"}`);
      }
      if (built.unsupported.length) parts.push(`${built.unsupported.length} unsupported`);
      if (json.skins.length) parts.push(`${json.skins.length} skin${json.skins.length === 1 ? "" : "s"}`);
      return parts.join(" · ");
    },
  };
}
