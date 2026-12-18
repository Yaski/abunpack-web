// Builds Three.js objects from the core's scene package: JSON plus one binary buffer.
//
// The package is not glTF: the page reads the offsets and creates `BufferAttribute`, `DataTexture`,
// `Skeleton` and `AnimationClip` objects directly. Coordinates are already right-handed with
// reversed winding, so nothing is mirrored here.

import * as THREE from "three";

export interface AttributeRef {
  offset: number;
  count?: number;
}

export interface PrimitiveDef {
  position: AttributeRef;
  count?: number;
  normal?: AttributeRef;
  tangent?: AttributeRef;
  color?: AttributeRef;
  uv?: AttributeRef;
  joints?: AttributeRef;
  weights?: AttributeRef;
  indices: AttributeRef;
  material?: number;
}

export interface MeshDef {
  name: string;
  primitives: PrimitiveDef[];
}

export interface MaterialDef {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  baseColorTexture?: number;
  normalTexture?: number;
  normalScale?: number;
  roughnessTexture?: number;
  metalnessTexture?: number;
  occlusionTexture?: number;
  emissiveTexture?: number;
  emissive?: [number, number, number];
  alphaMode: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff: number;
  doubleSided: boolean;
}

export interface TextureDef {
  image: number;
  repeat: [number, number];
  offset: [number, number];
  /** Unity's wrap modes: 0 repeat, 1 clamp, 2 mirror. */
  wrap?: [number, number];
  colorSpace: "srgb" | "linear";
}

export interface ImageDef {
  name: string;
  width: number;
  height: number;
  offset: number;
  length: number;
}

export interface SkinDef {
  joints: number[];
  inverseBindMatrices: AttributeRef;
}

export interface TrackDef {
  node: number;
  path: "position" | "quaternion" | "scale";
  times: AttributeRef;
  values: AttributeRef;
}

export interface AnimationDef {
  name: string;
  duration?: number;
  tracks?: TrackDef[];
  unsupported?: string;
}

export interface LodLevelDef {
  height?: number;
  nodes: number[];
}

export interface LodGroupDef {
  node: number;
  levels: LodLevelDef[];
}

export interface SceneJSON {
  roots: number[];
  nodes: {
    name: string;
    translation: [number, number, number];
    rotation: [number, number, number, number];
    scale: [number, number, number];
    children?: number[];
    mesh?: number;
    skin?: number;
  }[];
  meshes: MeshDef[];
  materials: MaterialDef[];
  textures: TextureDef[];
  images: ImageDef[];
  skins: SkinDef[];
  animations: AnimationDef[];
  lods?: LodGroupDef[];
  errors: string[];
}

export interface BuiltScene {
  root: THREE.Group;
  clips: THREE.AnimationClip[];
  unsupported: { name: string; reason: string }[];
  errors: string[];
  /** Primitives actually created; zero means the scene holds no geometry. */
  meshes: number;
  /** Highest LOD level count in the hierarchy; 0 when there are no multi-level LOD groups. */
  lodCount: number;
  /** Shows only the renderers of the selected LOD level, clamping per group. */
  setLod(level: number): void;
  bounds: THREE.Box3 | null;
  /** One material per package material, in the same order (the texture pass fills their maps). */
  materials: THREE.MeshStandardMaterial[];
  /** Textures created so far, disposed with the scene. */
  textures: THREE.Texture[];
  /** Every node of the hierarchy: what the lines and origin overlay draws. */
  nodes: THREE.Object3D[];
  dispose(): void;
}

/** A material texture from one image descriptor and its texture definition. */
function createDataTexture(
  image: ImageDef,
  def: TextureDef,
  bin: ArrayBuffer,
): THREE.DataTexture {
  const data = new Uint8Array(bin, image.offset, image.length);
  const texture = new THREE.DataTexture(data, image.width, image.height, THREE.RGBAFormat);
  texture.name = image.name;
  texture.colorSpace = def.colorSpace === "srgb" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // The mesh keeps Unity's flipped V, so the image is flipped on upload.
  texture.flipY = true;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const wrap = (mode: number | undefined): THREE.Wrapping =>
    mode === 1
      ? THREE.ClampToEdgeWrapping
      : mode === 2
        ? THREE.MirroredRepeatWrapping
        : THREE.RepeatWrapping;
  texture.wrapS = wrap(def.wrap?.[0]);
  texture.wrapT = wrap(def.wrap?.[1]);
  const [repeatU, repeatV] = def.repeat;
  texture.repeat.set(repeatU, repeatV);
  texture.offset.set(def.offset[0], def.offset[1]);
  texture.needsUpdate = true;
  return texture;
}

/** Gives an already built scene its textures: the second half of the two-pass load. */
export function applyImages(
  built: BuiltScene,
  imagesPkg: SceneJSON,
  bin: ArrayBuffer,
): void {
  const textures: (THREE.DataTexture | undefined)[] = imagesPkg.textures.map((def) => {
    const image = imagesPkg.images[def.image];
    if (!image) return undefined;
    const texture = createDataTexture(image, def, bin);
    built.textures.push(texture);
    return texture;
  });
  imagesPkg.materials.forEach((def, index) => {
    const material = built.materials[index];
    if (!material) return;
    const pick = (at?: number) => (at !== undefined ? textures[at] : undefined);
    const baseColor = pick(def.baseColorTexture);
    if (baseColor) material.map = baseColor;
    const roughness = pick(def.roughnessTexture);
    const metalness = pick(def.metalnessTexture);
    if (roughness) material.roughnessMap = roughness;
    if (metalness) material.metalnessMap = metalness;
    if (roughness || metalness) {
      // The maps carry the factors.
      material.roughness = 1;
      material.metalness = 1;
    }
    const normal = pick(def.normalTexture);
    if (normal) material.normalMap = normal;
    const emissive = pick(def.emissiveTexture);
    if (emissive) material.emissiveMap = emissive;
    material.needsUpdate = true;
  });
}

/** The path of a node from the scene root, the form animation tracks bind by. */
function pathOf(object: THREE.Object3D, names: Map<THREE.Object3D, string>): string {
  const parts: string[] = [];
  let current: THREE.Object3D | null = object;
  while (current) {
    const name = names.get(current);
    if (name === undefined) break;
    parts.unshift(name);
    current = current.parent;
  }
  return parts.join("/");
}

export function buildScene(pkg: SceneJSON, bin: ArrayBuffer): BuiltScene {
  const f32 = (ref: AttributeRef, count: number) =>
    new Float32Array(bin, ref.offset, count);
  const u16 = (ref: AttributeRef, count: number) =>
    new Uint16Array(bin, ref.offset, count);
  const u32 = (ref: AttributeRef, count: number) =>
    new Uint32Array(bin, ref.offset, count);

  const root = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  // Node objects first, so skins and animation paths can refer to any of them.
  const objects: THREE.Object3D[] = pkg.nodes.map((node) => {
    const object = new THREE.Object3D();
    object.name = node.name;
    object.position.fromArray(node.translation);
    object.quaternion.fromArray(node.rotation);
    object.scale.fromArray(node.scale);
    return object;
  });
  // Names must be unique for animation binding; a duplicate gets its index.
  const seen = new Map<string, number>();
  const names = new Map<THREE.Object3D, string>();
  objects.forEach((object, index) => {
    const seenCount = seen.get(object.name) ?? 0;
    seen.set(object.name, seenCount + 1);
    names.set(object, seenCount === 0 ? object.name : `${object.name} #${index}`);
    object.name = names.get(object)!;
  });
  pkg.nodes.forEach((node, index) => {
    for (const child of node.children ?? []) {
      objects[index].add(objects[child]);
    }
  });
  for (const index of pkg.roots) {
    root.add(objects[index]);
  }

  // LOD groups: only the selected level's renderer nodes stay visible, and previews start on LOD 0.
  const lodGroups = (pkg.lods ?? [])
    .filter((group) => group.levels.length > 1)
    .map((group) => ({
      levels: group.levels,
      nodes: new Set(group.levels.flatMap((level) => level.nodes)),
    }));
  const lodNodes = new Set<number>();
  for (const group of lodGroups) {
    for (const node of group.nodes) lodNodes.add(node);
  }
  const lodCount = lodGroups.reduce((max, group) => Math.max(max, group.levels.length), 0);
  const setLod = (level: number) => {
    if (lodCount <= 1) return;
    const selected = Math.max(0, Math.min(Math.trunc(level), lodCount - 1));
    const visible = new Set<number>();
    for (const group of lodGroups) {
      const active = group.levels[Math.min(selected, group.levels.length - 1)];
      for (const node of active.nodes) visible.add(node);
    }
    for (const node of lodNodes) {
      const object = objects[node];
      if (object) object.visible = visible.has(node);
    }
  };
  setLod(0);

  // Materials and their images are shared by every primitive that names them.
  const textures: THREE.Texture[] = [];
  const textureOf = (index: number): THREE.Texture | undefined => {
    if (textures[index]) return textures[index];
    const def = pkg.textures[index];
    if (!def) return undefined;
    const image = pkg.images[def.image];
    if (!image) return undefined;
    const texture = createDataTexture(image, def, bin);
    textures[index] = texture;
    disposables.push(texture);
    return texture;
  };

  const materials: THREE.MeshStandardMaterial[] = pkg.materials.map((def) => {
    const material = new THREE.MeshStandardMaterial();
    material.name = def.name;
    material.color.setRGB(
      def.baseColor[0],
      def.baseColor[1],
      def.baseColor[2],
      THREE.SRGBColorSpace,
    );
    material.opacity = def.baseColor[3];
    const baseColor = def.baseColorTexture !== undefined ? textureOf(def.baseColorTexture) : undefined;
    if (baseColor) material.map = baseColor;
    const roughness = def.roughnessTexture !== undefined ? textureOf(def.roughnessTexture) : undefined;
    const metalness = def.metalnessTexture !== undefined ? textureOf(def.metalnessTexture) : undefined;
    if (roughness) material.roughnessMap = roughness;
    if (metalness) material.metalnessMap = metalness;
    material.roughness = roughness ? 1 : def.roughness;
    material.metalness = metalness ? 1 : def.metallic;
    if (def.normalTexture !== undefined) {
      const normal = textureOf(def.normalTexture);
      if (normal) {
        material.normalMap = normal;
        const scale = def.normalScale ?? 1;
        material.normalScale.set(scale, scale);
      }
    }
    if (def.emissive) {
      material.emissive.setRGB(def.emissive[0], def.emissive[1], def.emissive[2], THREE.SRGBColorSpace);
      if (def.emissiveTexture !== undefined) {
        const emissive = textureOf(def.emissiveTexture);
        if (emissive) material.emissiveMap = emissive;
      }
    }
    if (def.alphaMode === "MASK") {
      material.alphaTest = def.alphaCutoff;
    } else if (def.alphaMode === "BLEND") {
      material.transparent = true;
      material.depthWrite = false;
    }
    material.side = def.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    disposables.push(material);
    return material;
  });
  const materialAt = (index: number | undefined): THREE.Material => {
    if (index !== undefined && materials[index]) return materials[index];
    const fallback = new THREE.MeshStandardMaterial({ color: 0xb9c0cc, roughness: 0.8 });
    disposables.push(fallback);
    return fallback;
  };

  let meshes = 0;
  const skeletons: THREE.Skeleton[] = [];
  const skinOf = (index: number): THREE.Skeleton => {
    if (skeletons[index]) return skeletons[index];
    const skin = pkg.skins[index];
    const bones = skin.joints
      .map((joint) => objects[joint])
      .filter(Boolean) as THREE.Bone[];
    const inverse = f32(skin.inverseBindMatrices, skin.joints.length * 16);
    const boneInverses = skin.joints.map((_, at) =>
      new THREE.Matrix4().fromArray(inverse, at * 16),
    );
    const skeleton = new THREE.Skeleton(bones, boneInverses);
    skeletons[index] = skeleton;
    return skeleton;
  };

  pkg.nodes.forEach((node, nodeIndex) => {
    if (node.mesh === undefined) return;
    const meshDef = pkg.meshes[node.mesh];
    if (!meshDef) return;
    for (const primitive of meshDef.primitives) {
      const count = primitive.count ?? primitive.position.count ?? 0;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(f32(primitive.position, count * 3), 3),
      );
      if (primitive.normal) {
        geometry.setAttribute("normal", new THREE.BufferAttribute(f32(primitive.normal, count * 3), 3));
      }
      if (primitive.tangent) {
        geometry.setAttribute(
          "tangent",
          new THREE.BufferAttribute(f32(primitive.tangent, count * 4), 4),
        );
      }
      if (primitive.color) {
        geometry.setAttribute("color", new THREE.BufferAttribute(f32(primitive.color, count * 4), 4));
      }
      if (primitive.uv) {
        geometry.setAttribute("uv", new THREE.BufferAttribute(f32(primitive.uv, count * 2), 2));
      }
      if (primitive.joints && primitive.weights) {
        geometry.setAttribute(
          "skinIndex",
          new THREE.BufferAttribute(u16(primitive.joints, count * 4), 4),
        );
        geometry.setAttribute(
          "skinWeight",
          new THREE.BufferAttribute(f32(primitive.weights, count * 4), 4),
        );
      }
      const indices = primitive.indices;
      const indexCount = indices.count ?? 0;
      geometry.setIndex(new THREE.BufferAttribute(u32(indices, indexCount), 1));
      if (!primitive.normal) geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      disposables.push(geometry);

      const material = materialAt(primitive.material);
      const mesh =
        node.skin !== undefined
          ? new THREE.SkinnedMesh(geometry, material)
          : new THREE.Mesh(geometry, material);
      mesh.name = meshDef.name;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      if (mesh instanceof THREE.SkinnedMesh) {
        mesh.frustumCulled = false;
        mesh.bind(skinOf(node.skin!));
      }
      objects[nodeIndex].add(mesh);
      meshes += 1;
    }
  });

  // Animation clips: track names are the node path from the root plus the channel.
  const clips: THREE.AnimationClip[] = [];
  const unsupported: { name: string; reason: string }[] = [];
  for (const animation of pkg.animations) {
    if (animation.unsupported || !animation.tracks?.length) {
      unsupported.push({
        name: animation.name,
        reason: animation.unsupported ?? "no playable tracks",
      });
      continue;
    }
    const tracks: THREE.KeyframeTrack[] = [];
    for (const track of animation.tracks) {
      const target = objects[track.node];
      if (!target) continue;
      const name = `${pathOf(target, names)}.${track.path}`;
      const times = f32(track.times, track.times.count ?? 0);
      const itemSize = track.path === "quaternion" ? 4 : 3;
      const values = f32(track.values, (track.values.count ?? 0) * itemSize);
      if (times.length < 2 || values.length !== times.length * itemSize) continue;
      tracks.push(
        track.path === "quaternion"
          ? new THREE.QuaternionKeyframeTrack(name, times, values)
          : new THREE.VectorKeyframeTrack(name, times, values),
      );
    }
    if (!tracks.length) {
      unsupported.push({
        name: animation.name,
        reason: "its curves do not resolve into this hierarchy",
      });
      continue;
    }
    const duration =
      animation.duration ?? Math.max(...tracks.map((track) => track.times[track.times.length - 1]));
    clips.push(new THREE.AnimationClip(animation.name, duration, tracks));
  }

  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  return {
    root,
    clips,
    unsupported,
    errors: pkg.errors ?? [],
    meshes,
    lodCount,
    setLod,
    bounds: bounds.isEmpty() ? null : bounds,
    materials,
    textures,
    nodes: objects,
    dispose() {
      for (const item of disposables) item.dispose();
      root.clear();
    },
  };
}
