import {
  loadBridge,
  type Asset,
  type AssetKind,
  type Bridge,
  type BundleInfo,
  type OpenProgress,
} from "./bridge";
import { createAudioView } from "./audio-view";
import { PreviewQueue, type PreviewImage } from "./previews";
import { createSceneView } from "./scene-view";
import { createTextureView } from "./texture-view";

// UI state: everything the page shows derives from these values.
interface State {
  bridge: Bridge | null;
  previews: PreviewQueue | null;
  bundles: BundleInfo[];
  assets: Asset[];
  /** Bundle chosen in the tree (`null` = all bundles). */
  selectedBundle: string | null;
  /** File chosen in the tree inside the selected bundle (`null` = the whole bundle). */
  selectedFile: string | null;
  /** Asset opened in the detail view (`null` = the catalog). */
  opened: Asset | null;
  /** The live viewer of the opened asset. */
  view: { dispose(): void } | null;
  /** Files chosen in the load dialog but not opened yet. */
  chosen: File[];
  loading: boolean;
  /** Scroll offset of the asset grid when an asset was opened, restored on the way back. */
  catalogScroll: number;
  /** The types the catalog keeps; empty means nothing matches. */
  categories: Set<Category>;
  /** The active sort and its direction. */
  sortField: SortField;
  sortDesc: boolean;
  /** The name filter typed in the header (empty = everything). */
  query: string;
  /** How the catalog lays its assets out. */
  layout: ViewMode;
}

const state: State = {
  bridge: null,
  previews: null,
  bundles: [],
  assets: [],
  selectedBundle: null,
  selectedFile: null,
  opened: null,
  view: null,
  chosen: [],
  loading: false,
  catalogScroll: 0,
  categories: new Set<Category>(["model", "mesh", "texture", "audio", "text", "other"]),
  sortField: "order",
  sortDesc: false,
  query: "",
  layout: "medium",
};

const el = {
  files: document.querySelector<HTMLInputElement>("#files")!,
  open: document.querySelector<HTMLButtonElement>("#open")!,
  status: document.querySelector<HTMLDivElement>("#status")!,
  progress: document.querySelector<HTMLDivElement>("#progress")!,
  progressBar: document.querySelector<HTMLDivElement>("#progress-bar")!,
  tree: document.querySelector<HTMLElement>("#tree")!,
  catalog: document.querySelector<HTMLElement>("#catalog")!,
  catalogGrid: document.querySelector<HTMLElement>("#catalog-grid")!,
  catalogTitle: document.querySelector<HTMLElement>("#catalog-title")!,
  catalogCount: document.querySelector<HTMLElement>("#catalog-count")!,
  catalogTools: document.querySelector<HTMLElement>("#catalog-tools")!,
  search: document.querySelector<HTMLInputElement>("#search")!,
  searchClear: document.querySelector<HTMLButtonElement>("#search-clear")!,
  filterSummary: document.querySelector<HTMLElement>("#filter-summary")!,
  filterMenu: document.querySelector<HTMLElement>("#filter-menu")!,
  sort: document.querySelector<HTMLSelectElement>("#sort")!,
  sortDir: document.querySelector<HTMLButtonElement>("#sort-dir")!,
  views: document.querySelector<HTMLElement>("#views")!,
  detail: document.querySelector<HTMLElement>("#detail")!,
  toolbarName: document.querySelector<HTMLElement>("#toolbar-name")!,
  toolbarType: document.querySelector<HTMLElement>("#toolbar-type")!,
  detailSummary: document.querySelector<HTMLElement>("#detail-summary")!,
  detailControls: document.querySelector<HTMLElement>("#detail-controls")!,
  detailBody: document.querySelector<HTMLElement>("#detail-body")!,
  detailHelp: document.querySelector<HTMLElement>("#detail-help")!,
  back: document.querySelector<HTMLButtonElement>("#back")!,
  main: document.querySelector<HTMLElement>("#main")!,
  dialog: document.querySelector<HTMLElement>("#dialog")!,
  drop: document.querySelector<HTMLElement>("#drop")!,
  chosen: document.querySelector<HTMLUListElement>("#chosen")!,
  dialogStatus: document.querySelector<HTMLSpanElement>("#dialog-status")!,
  dialogProgress: document.querySelector<HTMLElement>("#dialog-progress")!,
  dialogProgressBar: document.querySelector<HTMLElement>("#dialog-progress-bar")!,
  dialogProgressText: document.querySelector<HTMLElement>("#dialog-progress-text")!,
  cancel: document.querySelector<HTMLButtonElement>("#cancel")!,
  start: document.querySelector<HTMLButtonElement>("#start")!,
  close: document.querySelector<HTMLButtonElement>("#close")!,
};

/** Assets the catalog shows for the current tree selection. */
function visibleAssets(): Asset[] {
  return state.assets.filter((asset) => {
    if (state.selectedBundle && asset.bundle !== state.selectedBundle) return false;
    if (state.selectedFile && asset.file !== state.selectedFile) return false;
    return true;
  });
}

function kindLabel(kind: AssetKind): string {
  switch (kind) {
    case "texture":
      return "texture";
    case "model":
      return "model";
    case "sprite":
      return "sprite";
    case "audio":
      return "audio";
    case "text":
      return "text";
    case "binary":
      return "binary";
    default:
      return "object";
  }
}

/** The card badge: a Mesh is named Mesh, while a GameObject model root is named Model. */
function cardLabel(asset: Asset): string {
  if (asset.kind === "model") return asset.type === "Mesh" ? "Mesh" : "Model";
  return kindLabel(asset.kind);
}

function setStatus(text: string): void {
  el.status.textContent = text;
}

// The open dialog shows the phases of `Session::open` and an estimate of the time left. Unpacking
// is weighted by the bytes on disk, so the bar moves smoothly inside one big LZMA block too.
let openStarted = 0;
let openTimer: number | null = null;
let openFraction = 0;
let openLabel = "Starting…";

/** A short duration for the time-left estimate. */
function formatDuration(seconds: number): string {
  if (seconds < 1) return "less than a second";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

function paintOpenProgress(): void {
  const elapsed = openStarted ? (Date.now() - openStarted) / 1000 : 0;
  let left = "";
  // An average rate is steady enough; below a few percent it would only guess wildly.
  if (openFraction > 0.02 && openFraction < 0.999 && elapsed > 0.4) {
    const remaining = (elapsed / openFraction) * (1 - openFraction);
    left = ` · ~${formatDuration(remaining)} left`;
  }
  el.dialogProgressText.textContent = `${openLabel}${left}`;
  el.dialogProgressBar.style.width = `${Math.round(openFraction * 100)}%`;
}

function startOpenProgress(): void {
  openStarted = Date.now();
  openFraction = 0;
  openLabel = "Starting…";
  el.dialogProgress.hidden = false;
  el.dialogProgressBar.style.width = "0%";
  paintOpenProgress();
  openTimer = window.setInterval(paintOpenProgress, 500);
}

function stopOpenProgress(): void {
  if (openTimer !== null) window.clearInterval(openTimer);
  openTimer = null;
  el.dialogProgress.hidden = true;
}

/**
 * Turns the core's events into one smooth bar: unpacking is `done/total` bytes of the current
 * archive, weighted by that file's stored size; reading objects is the last tenth.
 */
function openProgressTracker(files: File[]): (progress: OpenProgress) => void {
  const totalStored = files.reduce((sum, file) => sum + file.size, 0) || 1;
  let completed = 0;
  let unpacking = 0;
  let documents = 0;
  return (progress) => {
    if (progress.phase === "bundles") {
      if (progress.done > completed) {
        completed = progress.done;
        unpacking = 0;
        if (completed >= progress.total) openLabel = "Reading objects…";
      } else {
        unpacking = 0;
        openLabel = `Unpacking ${progress.detail} (${progress.done + 1}/${progress.total})`;
      }
    } else if (progress.phase === "unpacking") {
      unpacking = progress.total > 0 ? progress.done / progress.total : 0;
      openLabel =
        `Unpacking ${progress.detail} (${completed + 1}/${files.length})` +
        ` · ${Math.round(unpacking * 100)}%`;
    } else {
      documents = progress.total > 0 ? progress.done / progress.total : 0;
      openLabel =
        progress.total > 0
          ? `Reading objects (${progress.done}/${progress.total} files)`
          : "Reading objects…";
    }
    const doneBytes =
      files.slice(0, completed).reduce((sum, file) => sum + file.size, 0) +
      (completed < files.length ? unpacking * files[completed].size : 0);
    openFraction = Math.min(1, (doneBytes / totalStored) * 0.9 + documents * 0.1);
    paintOpenProgress();
  };
}

function setPreviewProgress(done: number, total: number): void {
  const pending = total - done;
  if (pending > 0) {
    el.progress.hidden = false;
    el.progressBar.style.width = `${Math.round((done / Math.max(total, 1)) * 100)}%`;
  } else {
    el.progress.hidden = true;
    el.progressBar.style.width = "0%";
  }
}

// ── Tree ────────────────────────────────────────────────────────────────────────────────────────

function renderTree(): void {
  el.tree.replaceChildren();
  if (state.bundles.length === 0) {
    el.tree.append(paragraph("empty", "Choose bundle files to see their tree"));
    return;
  }

  const all = document.createElement("button");
  all.type = "button";
  all.className = "file all";
  all.textContent = `All bundles (${state.assets.length})`;
  if (!state.selectedBundle) all.classList.add("selected");
  all.addEventListener("click", () => {
    state.selectedBundle = null;
    state.selectedFile = null;
    renderTree();
    renderCatalog();
  });
  el.tree.append(all);

  for (const bundle of state.bundles) {
    const details = document.createElement("details");
    details.className = "bundle";
    // The opened asset's bundle stays expanded so its file is visible while the viewer is open.
    details.open =
      bundle.name === state.selectedBundle ||
      bundle.name === state.opened?.bundle ||
      state.bundles.length === 1;

    const summary = document.createElement("summary");
    const count = state.assets.filter((asset) => asset.bundle === bundle.name).length;
    const title = document.createElement("span");
    title.className = "bundle-name";
    title.textContent = bundle.name;
    const badge = document.createElement("span");
    badge.className = "count";
    badge.textContent = String(count);
    summary.append(title, badge);
    summary.title = [
      bundle.unityVersion,
      `${formatBytes(bundle.size)} archived`,
      ...(bundle.dependencies.length ? [`depends on ${bundle.dependencies.join(", ")}`] : []),
      ...bundle.errors,
    ].join("\n");
    summary.addEventListener("click", (event) => {
      // Selecting a bundle expands it and filters the catalog.
      event.preventDefault();
      details.open = true;
      state.selectedBundle = bundle.name;
      state.selectedFile = null;
      renderTree();
      renderCatalog();
    });
    if (bundle.name === state.selectedBundle) details.classList.add("selected");
    if (bundle.name === state.opened?.bundle) details.classList.add("highlight");
    details.append(summary);

    for (const file of bundle.files) {
      if (!file.serialized) continue;
      const row = document.createElement("div");
      row.className = "file";
      const name = document.createElement("span");
      name.className = "file-name";
      name.textContent = file.path;
      const assets = document.createElement("span");
      assets.className = "count";
      assets.textContent = String(file.assets);
      row.append(name, assets);
      if (bundle.name === state.selectedBundle && file.path === state.selectedFile) {
        row.classList.add("selected");
      }
      if (state.opened && state.opened.bundle === bundle.name && state.opened.file === file.path) {
        row.classList.add("highlight");
      }
      row.addEventListener("click", () => {
        state.selectedBundle = bundle.name;
        state.selectedFile = file.path;
        renderTree();
        renderCatalog();
      });
      details.append(row);
    }
    if (bundle.errors.length) {
      const errors = document.createElement("div");
      errors.className = "tree-error";
      errors.textContent = bundle.errors.join("\n");
      details.append(errors);
    }
    el.tree.append(details);
  }
}

// ── Catalog ────────────────────────────────────────────────────────────────────────────────────

/** What the type filter groups: the viewer's kinds, with meshes split out of the model kind. */
type Category = "model" | "mesh" | "sprite" | "texture" | "audio" | "text" | "other";
type ViewMode = "large" | "medium" | "list" | "table";
type SortField =
  | "order"
  | "name"
  | "type"
  | "size"
  | "decoded"
  | "texture"
  | "triangles"
  | "bones"
  | "textures"
  | "mips"
  | "duration";

const CATEGORIES: { id: Category; label: string }[] = [
  { id: "model", label: "Models" },
  { id: "mesh", label: "Meshes" },
  { id: "sprite", label: "Sprites" },
  { id: "texture", label: "Textures" },
  { id: "audio", label: "Audio" },
  { id: "text", label: "Texts" },
  { id: "other", label: "Other" },
];

/** Each sort with the direction it starts in; the arrow button flips it. */
const SORTS: { id: SortField; label: string; desc: boolean }[] = [
  { id: "order", label: "Bundle order", desc: false },
  { id: "name", label: "Name", desc: false },
  { id: "type", label: "Type", desc: false },
  { id: "size", label: "Stored size", desc: true },
  { id: "decoded", label: "Decoded size", desc: true },
  { id: "texture", label: "Texture size", desc: true },
  { id: "mips", label: "Mips", desc: true },
  { id: "triangles", label: "Triangles", desc: true },
  { id: "bones", label: "Bones", desc: true },
  { id: "textures", label: "Textures used", desc: true },
  { id: "duration", label: "Length", desc: true },
];

const VIEWS: { id: ViewMode; label: string; title: string }[] = [
  { id: "large", label: "Large", title: "Large previews" },
  { id: "medium", label: "Medium", title: "Medium previews" },
  { id: "list", label: "List", title: "One row per asset" },
  { id: "table", label: "Table", title: "Columns of details" },
];

/** The filter category of an asset: a `Mesh` is a mesh, not a model root. */
function categoryOf(asset: Asset): Category {
  if (asset.kind === "model") return asset.type === "Mesh" ? "mesh" : "model";
  if (
    asset.kind === "texture" ||
    asset.kind === "sprite" ||
    asset.kind === "audio" ||
    asset.kind === "text"
  ) {
    return asset.kind;
  }
  return "other";
}

/** The glyph of a row or a table cell: the box is too small for the full kind name. */
function shortLabel(asset: Asset): string {
  switch (asset.kind) {
    case "model":
      return asset.type === "Mesh" ? "mesh" : "model";
    case "texture":
      return "tex";
    case "audio":
      return "snd";
    case "text":
      return "txt";
    default:
      return asset.type.slice(0, 5).toLowerCase();
  }
}

/** The numeric value a sort reads, or `undefined` when the asset has no such number. */
function sortValue(asset: Asset, field: SortField): number | undefined {
  const meta = asset.meta ?? {};
  switch (field) {
    case "size":
      return asset.size;
    case "decoded":
      return asset.decodedSize;
    case "texture":
      return meta.width && meta.height ? meta.width * meta.height : undefined;
    case "triangles":
      return meta.triangles;
    case "bones":
      return meta.bones;
    case "textures":
      return meta.textures;
    case "mips":
      return meta.mips;
    case "duration":
      return meta.seconds;
    default:
      return undefined;
  }
}

/** The assets in the active order; assets without the value come last in both directions. */
function sorted(assets: Asset[]): Asset[] {
  const field = state.sortField;
  if (field === "order") return assets;
  const desc = state.sortDesc;
  const key = (asset: Asset): string | number | undefined => {
    if (field === "name") return asset.name.toLowerCase();
    if (field === "type") return `${asset.type} ${categoryOf(asset)}`;
    return sortValue(asset, field);
  };
  return [...assets].sort((a, b) => {
    const left = key(a);
    const right = key(b);
    if (left === undefined && right === undefined) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    const order =
      typeof left === "string" && typeof right === "string"
        ? left.localeCompare(right)
        : Number(left) - Number(right);
    return desc ? -order : order;
  });
}

function renderCatalog(): void {
  const all = visibleAssets();
  const query = state.query.trim().toLowerCase();
  const filtered = all.filter(
    (asset) =>
      state.categories.has(categoryOf(asset)) &&
      (query === "" || asset.name.toLowerCase().includes(query)),
  );
  const shown = sorted(filtered);
  el.catalogTitle.textContent =
    state.selectedFile ??
    (state.selectedBundle ? `${state.selectedBundle}` : "All assets");
  el.catalogCount.textContent =
    shown.length === all.length
      ? `${shown.length} asset${shown.length === 1 ? "" : "s"}`
      : `${shown.length} of ${all.length}`;
  el.catalogGrid.className = `catalog view-${state.layout}`;
  el.catalogGrid.replaceChildren();
  if (state.bundles.length === 0) {
    el.catalogGrid.append(paragraph("empty", "Assets from the loaded bundles will appear here"));
    return;
  }
  if (shown.length === 0) {
    el.catalogGrid.append(
      paragraph(
        "empty",
        all.length === 0
          ? "No previewable assets in this selection"
          : "No assets of the selected types here",
      ),
    );
    return;
  }
  if (state.layout === "table") {
    el.catalogGrid.append(assetTable(shown));
    return;
  }
  for (const asset of shown) {
    el.catalogGrid.append(state.layout === "list" ? listRow(asset) : card(asset));
  }
}

/** A preview box: the canvas the preview queue paints into, over a kind label. */
function thumbBox(kind: "card" | "mini"): {
  box: HTMLElement;
  canvas: HTMLCanvasElement;
  glyph: HTMLElement;
} {
  const box = document.createElement("div");
  box.className = kind === "card" ? "thumb" : "mini-thumb";
  const canvas = document.createElement("canvas");
  canvas.className = "thumb-canvas";
  canvas.hidden = true;
  const glyph = document.createElement("span");
  glyph.className = "glyph";
  box.append(canvas, glyph);
  return { box, canvas, glyph };
}

/** Click or Enter opens the asset; every layout shares it. */
function wireOpen(element: HTMLElement, asset: Asset): void {
  element.addEventListener("click", () => void openAsset(asset));
  element.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void openAsset(asset);
    }
  });
}

function attachPreview(
  element: HTMLElement,
  asset: Asset,
  thumb: ReturnType<typeof thumbBox>,
  compact = false,
): void {
  const label = compact ? shortLabel(asset) : cardLabel(asset);
  const paint = (image: PreviewImage): void => {
    // A row or a table cell has room for a small frame or a word, not for a caption.
    if (!compact) {
      paintPreview(element, thumb.box, thumb.canvas, thumb.glyph, image);
      return;
    }
    element.classList.remove("pending");
    element.classList.toggle("failed", Boolean(image.error));
    if (image.bitmap) {
      thumb.canvas.width = image.bitmap.width;
      thumb.canvas.height = image.bitmap.height;
      thumb.canvas.getContext("2d")?.drawImage(image.bitmap, 0, 0);
      thumb.canvas.hidden = false;
      thumb.glyph.hidden = true;
      return;
    }
    thumb.canvas.hidden = true;
    thumb.glyph.hidden = false;
    thumb.glyph.textContent = label;
  };
  thumb.glyph.textContent = label;
  paint({ kind: "icon", label });
  state.previews?.attach(element, asset, paint);
}

function card(asset: Asset): HTMLElement {
  const element = document.createElement("div");
  element.className = "card pending";
  element.dataset.id = asset.id;
  element.tabIndex = 0;
  element.setAttribute("role", "button");
  element.setAttribute("aria-label", `${asset.name} (${cardLabel(asset)})`);

  const thumb = thumbBox("card");
  const badge = document.createElement("span");
  badge.className = `badge kind-${asset.kind}`;
  badge.textContent = cardLabel(asset);

  // The card is the preview: kind top-left, size top-right, name bottom-centre.
  const stored = asset.size ?? undefined;
  const decoded = asset.decodedSize ?? undefined;
  const size = document.createElement("span");
  size.className = "card-size";
  if (stored !== undefined) size.textContent = formatBytes(stored);
  // A model root's own object is tiny and says nothing about its hierarchy: no number on the card.
  if (stored === undefined || (asset.kind === "model" && decoded === undefined)) {
    size.hidden = true;
  }
  const name = document.createElement("div");
  name.className = "card-name";
  name.textContent = asset.name;
  thumb.box.append(badge, size, name);

  element.title = detailTitle(asset);
  element.append(thumb.box);
  attachPreview(element, asset, thumb);
  wireOpen(element, asset);
  return element;
}

/** One line of the list layout: a small preview, the name, the type and the stored size. */
function listRow(asset: Asset): HTMLElement {
  const element = document.createElement("div");
  element.className = "row pending";
  element.dataset.id = asset.id;
  element.tabIndex = 0;
  element.setAttribute("role", "button");
  element.setAttribute("aria-label", `${asset.name} (${cardLabel(asset)})`);

  const thumb = thumbBox("mini");
  const name = document.createElement("div");
  name.className = "row-name";
  name.textContent = asset.name;
  const type = document.createElement("div");
  type.className = "row-type";
  type.textContent = asset.type;
  const size = document.createElement("div");
  size.className = "row-size";
  size.textContent = asset.size !== undefined ? formatBytes(asset.size) : "";
  element.append(thumb.box, name, type, size);

  element.title = detailTitle(asset);
  attachPreview(element, asset, thumb, true);
  wireOpen(element, asset);
  return element;
}

/** The table layout: one row per asset with the facts the core knows without decoding. */
function assetTable(assets: Asset[]): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.className = "asset-table";

  const columns: { label: string; field?: SortField; className?: string }[] = [
    { label: "", className: "preview" },
    { label: "Name", field: "name", className: "name" },
    { label: "Type", field: "type" },
    { label: "Stored", field: "size", className: "num" },
    { label: "Decoded", field: "decoded", className: "num" },
    { label: "Texture", field: "texture", className: "num" },
    { label: "Mips", field: "mips", className: "num" },
    { label: "Triangles", field: "triangles", className: "num" },
    { label: "Bones", field: "bones", className: "num" },
    { label: "Textures", field: "textures", className: "num" },
    { label: "Length", field: "duration", className: "num" },
  ];

  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const column of columns) {
    const cell = document.createElement("th");
    cell.className = column.className ?? "";
    cell.textContent = column.label;
    if (column.field) {
      const active = state.sortField === column.field;
      if (active) {
        cell.dataset.active = "true";
        cell.textContent = `${column.label} ${arrow(state.sortField)}`;
      }
      cell.tabIndex = 0;
      cell.setAttribute("role", "button");
      cell.title = `Sort by ${column.label.toLowerCase()}`;
      const activate = () => {
        if (state.sortField === column.field) state.sortDesc = !state.sortDesc;
        else {
          state.sortField = column.field!;
          state.sortDesc = SORTS.find((sort) => sort.id === column.field)?.desc ?? false;
        }
        syncSort();
        renderCatalog();
      };
      cell.addEventListener("click", activate);
      cell.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      });
    }
    headRow.append(cell);
  }
  head.append(headRow);

  const body = document.createElement("tbody");
  for (const asset of assets) {
    const meta = asset.meta ?? {};
    const row = document.createElement("tr");
    row.dataset.id = asset.id;
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `${asset.name} (${kindLabel(asset.kind)})`);
    row.title = detailTitle(asset);

    const preview = document.createElement("td");
    preview.className = "preview";
    const thumb = thumbBox("mini");
    preview.append(thumb.box);

    const cell = (text: string, className = "") => {
      const td = document.createElement("td");
      td.className = className;
      td.textContent = text;
      return td;
    };
    const texture = meta.width && meta.height ? `${meta.width}×${meta.height}` : "";
    row.append(
      preview,
      cell(asset.name, "name"),
      cell(asset.type),
      cell(asset.size !== undefined && asset.size !== null ? formatBytes(asset.size) : "", "num"),
      cell(asset.decodedSize !== undefined && asset.decodedSize !== null ? formatBytes(asset.decodedSize) : "", "num"),
      cell(texture, "num"),
      cell(meta.mips !== undefined ? String(meta.mips) : "", "num"),
      cell(meta.triangles !== undefined ? meta.triangles.toLocaleString() : "", "num"),
      cell(meta.bones !== undefined ? String(meta.bones) : "", "num"),
      cell(meta.textures !== undefined ? String(meta.textures) : "", "num"),
      cell(meta.seconds !== undefined ? `${meta.seconds.toFixed(2)} s` : "", "num"),
    );
    attachPreview(row, asset, thumb, true);
    wireOpen(row, asset);
    body.append(row);
  }

  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function detailTitle(asset: Asset): string {
  const stored = asset.size;
  const decoded = asset.decodedSize;
  const meta = asset.meta ?? {};
  const facts = [
    `${asset.name}`,
    `${asset.type} · ${asset.file}`,
    stored !== undefined ? `${formatBytes(stored)} stored` : "",
    decoded !== undefined ? `${formatBytes(decoded)} decoded` : "",
    meta.width && meta.height ? `${meta.width}×${meta.height}, ${meta.mips} mips` : "",
    meta.triangles !== undefined ? `${meta.triangles.toLocaleString()} triangles` : "",
    meta.bones !== undefined ? `${meta.bones} bones` : "",
    meta.textures !== undefined ? `${meta.textures} textures` : "",
    meta.seconds !== undefined ? `${meta.seconds.toFixed(2)} s` : "",
  ].filter(Boolean);
  return facts.join("\n");
}

/** The sort button shows a direction that reads naturally for the field. */
function arrow(field: SortField): string {
  if (field === "order") return "";
  if (field === "name" || field === "type") return state.sortDesc ? "Z→A" : "A→Z";
  return state.sortDesc ? "↓" : "↑";
}

function syncSort(): void {
  el.sort.value = state.sortField;
  el.sortDir.textContent = state.sortField === "order" ? "—" : state.sortDesc ? "↓" : "↑";
  el.sortDir.disabled = state.sortField === "order";
  el.sortDir.title = state.sortField === "order" ? "Bundle order has no direction" : "Flip the order";
}

function paintSearch(): void {
  el.searchClear.hidden = state.query === "";
}

function paintFilterSummary(): void {
  const chosen = CATEGORIES.filter((category) => state.categories.has(category.id));
  if (chosen.length === CATEGORIES.length) el.filterSummary.textContent = "All types";
  else if (chosen.length === 0) el.filterSummary.textContent = "No types";
  else {
    const names = chosen.slice(0, 2).map((category) => category.label);
    const rest = chosen.length - names.length;
    el.filterSummary.textContent = `${names.join(", ")}${rest > 0 ? ` +${rest}` : ""}`;
  }
}

/** Fills the filter menu, the sort list and the layout buttons once. */
function buildCatalogControls(): void {
  for (const category of CATEGORIES) {
    const label = document.createElement("label");
    label.className = "filter-item";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = state.categories.has(category.id);
    box.addEventListener("change", () => {
      if (box.checked) state.categories.add(category.id);
      else state.categories.delete(category.id);
      paintFilterSummary();
      renderCatalog();
    });
    label.append(box, document.createTextNode(category.label));
    el.filterMenu.append(label);
  }
  const actions = document.createElement("div");
  actions.className = "filter-actions";
  const all = document.createElement("button");
  all.type = "button";
  all.className = "link";
  all.textContent = "All";
  all.addEventListener("click", () => {
    for (const category of CATEGORIES) state.categories.add(category.id);
    el.filterMenu
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
      .forEach((box) => (box.checked = true));
    paintFilterSummary();
    renderCatalog();
  });
  const none = document.createElement("button");
  none.type = "button";
  none.className = "link";
  none.textContent = "None";
  none.addEventListener("click", () => {
    state.categories.clear();
    el.filterMenu
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
      .forEach((box) => (box.checked = false));
    paintFilterSummary();
    renderCatalog();
  });
  actions.append(all, none);
  el.filterMenu.append(actions);

  for (const sort of SORTS) {
    const option = document.createElement("option");
    option.value = sort.id;
    option.textContent = sort.label;
    el.sort.append(option);
  }
  el.sort.addEventListener("change", () => {
    state.sortField = el.sort.value as SortField;
    state.sortDesc = SORTS.find((sort) => sort.id === state.sortField)?.desc ?? false;
    syncSort();
    renderCatalog();
  });
  el.sortDir.addEventListener("click", () => {
    state.sortDesc = !state.sortDesc;
    syncSort();
    renderCatalog();
  });

  for (const view of VIEWS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = view.label;
    button.title = view.title;
    button.setAttribute("aria-pressed", String(state.layout === view.id));
    button.addEventListener("click", () => {
      state.layout = view.id;
      el.views
        .querySelectorAll("button")
        .forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      renderCatalog();
    });
    el.views.append(button);
  }

  el.search.addEventListener("input", () => {
    state.query = el.search.value;
    paintSearch();
    renderCatalog();
  });
  el.searchClear.addEventListener("click", () => {
    state.query = "";
    el.search.value = "";
    paintSearch();
    renderCatalog();
    el.search.focus();
  });
  paintSearch();

  paintFilterSummary();
  syncSort();
}

function paintPreview(
  card: HTMLElement,
  thumb: HTMLElement,
  canvas: HTMLCanvasElement,
  glyph: HTMLElement,
  image: PreviewImage,
): void {
  card.classList.remove("pending");
  card.classList.toggle("failed", Boolean(image.error));
  if (image.bitmap) {
    canvas.width = image.bitmap.width;
    canvas.height = image.bitmap.height;
    canvas.getContext("2d")?.drawImage(image.bitmap, 0, 0);
    canvas.hidden = false;
    glyph.hidden = true;
    return;
  }
  if (image.kind === "text" && image.text) {
    const pre = thumb.querySelector("pre.preview-text");
    if (pre) pre.textContent = image.text;
    else {
      const element = document.createElement("pre");
      element.className = "preview-text";
      element.textContent = image.text;
      thumb.append(element);
      glyph.hidden = true;
    }
    return;
  }
  canvas.hidden = true;
  glyph.hidden = false;
  glyph.textContent = image.error
    ? "preview failed"
    : image.label ?? glyph.textContent ?? "";
  glyph.title = image.error ?? image.label ?? "";
}

// ── Detail ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Drops the open viewer. Releasing a model's textures and its GPU context costs tens of megabytes
 * of driver work, and doing it in the very frame that replaces the 3D view with the catalog can
 * leave the panel white until the next paint: the teardown waits two frames, by which time the
 * catalog is on screen and the canvas is already hidden.
 */
function dropView(): void {
  const view = state.view;
  state.view = null;
  if (!view) return;
  requestAnimationFrame(() => requestAnimationFrame(() => view.dispose()));
}

async function openAsset(asset: Asset): Promise<void> {
  state.opened = asset;
  state.catalogScroll = el.main.scrollTop;
  dropView();
  el.catalog.hidden = true;
  el.detail.hidden = false;
  el.catalogTools.hidden = true;
  el.main.scrollTop = 0;
  el.toolbarName.textContent = asset.name;
  el.toolbarName.title = `${asset.name}\n${asset.type} · ${asset.file}`;
  el.toolbarType.textContent = `${asset.type} · ${kindLabel(asset.kind)}`;
  el.detailSummary.textContent = "";
  el.detailControls.replaceChildren();
  el.detailBody.replaceChildren(paragraph("hint", "Loading…"));
  el.detailHelp.textContent = "";
  state.previews?.setPaused(true);
  renderTree();

  try {
    await renderDetail(asset);
  } catch (error) {
    el.detailBody.replaceChildren(paragraph("hint error", String(error)));
  }
}

async function renderDetail(asset: Asset): Promise<void> {
  const bridge = state.bridge;
  if (!bridge) throw new Error("The core is not connected");
  el.detailBody.replaceChildren();
  switch (asset.kind) {
    case "texture": {
      // The size, format, mips and the selected face/layer live in the header, not under the stage.
      const view = await createTextureView(el.detailBody, bridge, asset, {
        // The controls sit in the middle of the header bar, in line with the name.
        controlsHost: el.detailControls,
        onCaption: (text) => {
          el.detailSummary.textContent = text;
        },
      });
      state.view = view;
      break;
    }
    case "model": {
      const view = await createSceneView(el.detailBody, bridge, asset, {
        controlsHost: el.detailControls,
      });
      state.view = view;
      el.detailSummary.textContent = view.summary();
      break;
    }
    case "audio": {
      const view = await createAudioView(el.detailBody, bridge, asset);
      state.view = view;
      el.detailSummary.textContent = view.summary();
      el.detailHelp.textContent = "Leaving the view stops playback.";
      break;
    }
    case "text": {
      const text = await bridge.text(asset);
      const view = document.createElement("textarea");
      view.className = "text-view";
      view.readOnly = true;
      view.spellcheck = false;
      view.value = text;
      el.detailBody.replaceChildren(view);
      el.detailHelp.textContent = "The text can be selected and copied (Ctrl+A, Ctrl+C).";
      break;
    }
    case "binary": {
      el.detailBody.replaceChildren(infoPanel(asset, "not read"));
      break;
    }
    default: {
      // A material, a mesh, a clip: the document is the only view it has.
      const text = await bridge.document(asset);
      const view = document.createElement("textarea");
      view.className = "text-view";
      view.readOnly = true;
      view.spellcheck = false;
      view.value = text;
      el.detailBody.replaceChildren(view);
      break;
    }
  }
}

function infoPanel(asset: Asset, note: string): HTMLElement {
  const info = document.createElement("div");
  info.className = "info";
  const name = document.createElement("div");
  name.className = "name";
  name.textContent = asset.name;
  const detail = document.createElement("div");
  detail.textContent = `${asset.type} · ${note}`;
  info.append(name, detail);
  return info;
}

function closeDetail(): void {
  // The panel goes away before the viewer does: a canvas that is torn down while it is visible can
  // spend a frame white on screen.
  el.detail.hidden = true;
  el.catalog.hidden = false;
  dropView();
  el.catalogTools.hidden = false;
  state.opened = null;
  el.detailBody.replaceChildren();
  el.detailControls.replaceChildren();
  el.toolbarName.textContent = "";
  el.toolbarName.title = "";
  el.toolbarType.textContent = "";
  state.previews?.setPaused(false);
  renderTree();
  renderCatalog();
  // The grid is rebuilt, so the offset is applied once it has its height again.
  const top = state.catalogScroll;
  requestAnimationFrame(() => {
    el.main.scrollTop = top;
  });
}

// ── Load dialog ───────────────────────────────────────────────────────────────────────────────

function openDialog(files: File[] = []): void {
  state.chosen = files.filter(isBundleFile);
  renderChosen();
  el.dialog.hidden = false;
  el.dialogStatus.textContent = "";
  el.start.disabled = state.chosen.length === 0;
  document.body.classList.add("modal-open");
}

function closeDialog(): void {
  el.dialog.hidden = true;
  document.body.classList.remove("modal-open");
}

/**
 * A Unity AssetBundle is either named `*.bundle` or carries no extension at all (the default when
 * the bundle name has no suffix). Everything else — `.manifest`, `.meta`, images, text — is a
 * sidecar and is ignored.
 */
function isBundleFile(file: File): boolean {
  if (file.size === 0) return false;
  const name = file.name.toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot <= 0 || name.endsWith(".bundle");
}

function addChosen(files: File[]): void {
  let ignored = 0;
  for (const file of files) {
    if (!isBundleFile(file)) {
      ignored += 1;
      continue;
    }
    // The same file chosen twice is still one bundle.
    if (!state.chosen.some((other) => other.name === file.name && other.size === file.size)) {
      state.chosen.push(file);
    }
  }
  if (ignored > 0) {
    el.dialogStatus.textContent =
      `Ignored ${ignored} file${ignored === 1 ? "" : "s"} that ` +
      `${ignored === 1 ? "is" : "are"} not ${ignored === 1 ? "a bundle" : "bundles"}.`;
  }
  renderChosen();
}

function renderChosen(): void {
  el.chosen.replaceChildren();
  for (const [index, file] of state.chosen.entries()) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.className = "chosen-name";
    name.textContent = file.name;
    name.title = file.name;
    const size = document.createElement("span");
    size.className = "chosen-size";
    size.textContent = formatBytes(file.size);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.addEventListener("click", () => {
      state.chosen.splice(index, 1);
      renderChosen();
    });
    row.append(name, size, remove);
    el.chosen.append(row);
  }
  el.start.disabled = state.chosen.length === 0 || state.loading;
}

// ── Loading ───────────────────────────────────────────────────────────────────────────────────

/**
 * A 32-bit WebAssembly module addresses 4 GB, so a set of bundles can be too large to open at once:
 * a large LZMA bundle needs its whole unpacked content in memory, and the module traps (out of
 * memory) when the set does not fit. There is no per-file limit: a single 600 MB bundle opens
 * fine, while a whole 3 GB Addressables set cannot. Such a set comes back as a clear error from the
 * core, and the worker behind it is replaced.
 */
async function openFiles(files: File[]): Promise<void> {
  if (files.length === 0 || state.loading) return;
  state.loading = true;
  el.start.disabled = true;
  el.close.disabled = true;
  el.dialogStatus.textContent = `Reading ${files.length} file${files.length === 1 ? "" : "s"}…`;
  startOpenProgress();
  try {
    state.bridge ??= await loadBridge();
    const result = await state.bridge.open(files, openProgressTracker(files));
    state.bundles = result.bundles;
    state.assets = result.assets;
    state.selectedBundle = null;
    state.selectedFile = null;
    el.detail.hidden = true;
    el.catalog.hidden = false;
    dropView();
    state.opened = null;
    // A set loaded from an open viewer starts in the catalog: the header goes back to the catalog
    // controls, the old asset's name and type leave it, and the preview queue is not left paused.
    el.catalogTools.hidden = false;
    el.detailBody.replaceChildren();
    el.detailControls.replaceChildren();
    el.detailSummary.textContent = '';
    el.detailHelp.textContent = '';
    el.toolbarName.textContent = '';
    el.toolbarName.title = '';
    el.toolbarType.textContent = '';
    state.query = '';
    el.search.value = '';
    paintSearch();
    state.previews?.setPaused(false);
    state.previews ??= new PreviewQueue(state.bridge, {
      onProgress: setPreviewProgress,
    });
    state.previews.clear();
    const errors = result.bundles.reduce((sum, bundle) => sum + bundle.errors.length, 0);
    setStatus(
      `${result.bundles.length} bundle${result.bundles.length === 1 ? "" : "s"} · ` +
        `${result.assets.length} asset${result.assets.length === 1 ? "" : "s"}` +
        (errors ? ` · ${errors} read error${errors === 1 ? "" : "s"}` : ""),
    );
    el.close.disabled = false;
    state.catalogScroll = 0;
    closeDialog();
    renderTree();
    renderCatalog();
    el.main.scrollTop = 0;
  } catch (error) {
    setStatus("Could not open the files");
    el.dialogStatus.textContent = error instanceof Error ? error.message : String(error);
    el.start.disabled = state.chosen.length === 0;
    el.close.disabled = state.bundles.length === 0;
  } finally {
    state.loading = false;
    stopOpenProgress();
  }
}

/// Drops the whole set: the viewer, the preview pool and the session's buffers.
async function closeSet(): Promise<void> {
  if (state.loading || state.bundles.length === 0) return;
  el.detail.hidden = true;
  el.catalog.hidden = false;
  dropView();
  el.catalogTools.hidden = false;
  state.opened = null;
  state.previews?.clear();
  state.bundles = [];
  state.assets = [];
  state.selectedBundle = null;
  state.selectedFile = null;
  el.detailBody.replaceChildren();
  el.detailControls.replaceChildren();
  el.toolbarName.textContent = "";
  el.toolbarName.title = "";
  el.toolbarType.textContent = "";
  el.close.disabled = true;
  state.catalogScroll = 0;
  setStatus("No bundles loaded");
  setPreviewProgress(0, 0);
  renderTree();
  renderCatalog();
  el.main.scrollTop = 0;
  try {
    await state.bridge?.close();
  } catch (error) {
    setStatus(`The set is cleared, but the session did not close: ${error}`);
  }
}

// ── Small helpers ──────────────────────────────────────────────────────────────────────────────

function paragraph(className: string, text: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = text;
  return element;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function filesFrom(list: FileList | null): File[] {
  return list ? [...list] : [];
}

// ── Wiring ─────────────────────────────────────────────────────────────────────────────────────

buildCatalogControls();
el.open.addEventListener("click", () => openDialog());
el.close.addEventListener("click", () => void closeSet());
el.files.addEventListener("change", () => {
  addChosen(filesFrom(el.files.files));
  el.files.value = "";
});
el.cancel.addEventListener("click", closeDialog);
el.start.addEventListener("click", () => void openFiles(state.chosen));
el.back.addEventListener("click", closeDetail);
el.dialog.addEventListener("click", (event) => {
  if (event.target === el.dialog) closeDialog();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!el.dialog.hidden) closeDialog();
  else if (state.opened) closeDetail();
});

const highlight = () => el.drop.classList.toggle("over", true);
const unhighlight = () => el.drop.classList.remove("over");
el.drop.addEventListener("dragover", (event) => {
  event.preventDefault();
  highlight();
});
el.drop.addEventListener("dragleave", unhighlight);
el.drop.addEventListener("drop", (event) => {
  event.preventDefault();
  unhighlight();
  addChosen(filesFrom(event.dataTransfer?.files ?? null));
});

// Dropping anywhere on the page opens the dialog with those files.
document.addEventListener("dragover", (event) => {
  if (el.dialog.hidden) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  if (!el.dialog.hidden) return;
  event.preventDefault();
  const files = filesFrom(event.dataTransfer?.files ?? null);
  if (files.length) openDialog(files);
});

renderTree();
renderCatalog();
