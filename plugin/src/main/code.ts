import {
  describe3dSettings,
  getBounds,
  readTransform3dForOutput,
  serializeNode,
  serializeSingleNode,
} from "./serializer";
import type { SerializableNode } from "./serializer";
import { addLayersToFrame } from "../html-figma/figma";
import { getPrototypeConnections, scanPrototype, tracePrototypeFlow } from "./prototype";

type RequestType =
  | "get_document"
  | "get_selection"
  | "get_node"
  | "get_prototype_connections"
  | "trace_prototype_flow"
  | "get_layout_tree"
  | "get_styles"
  | "get_metadata"
  | "get_design_context"
  | "get_variable_defs"
  | "get_screenshot"
  | "set_node_visibility"
  | "set_text_content"
  | "set_text_properties"
  | "set_node_properties"
  | "set_solid_fill"
  | "set_gradient_fill"
  | "set_effects"
  | "set_stroke_properties"
  | "set_auto_layout"
  | "create_page"
  | "create_frame"
  | "create_text"
  | "create_shape"
  | "create_image"
  | "create_svg"
  | "create_sticky"
  | "create_connector"
  | "create_section"
  | "create_shape_with_text"
  | "import_html_layers"
  | "duplicate_nodes"
  | "duplicate_with_offset"
  | "fit_to_content"
  | "distribute_horizontally"
  | "distribute_vertically"
  | "align_to_grid"
  | "place_below"
  | "place_right_of"
  | "reparent_nodes"
  | "group_nodes"
  | "ungroup_node"
  | "set_selection"
  | "scroll_and_zoom_into_view"
  | "delete_nodes"
  | "run_script"
  | "get_motion_styles"
  | "get_node_motion"
  | "apply_animation_style"
  | "remove_animation_style"
  | "apply_manual_keyframe_track"
  | "remove_manual_keyframe_track"
  | "set_timeline_duration";

type ServerRequestParams = Record<string, unknown> & {
  format?: "PNG" | "SVG" | "JPG" | "PDF";
  scale?: number;
  /**
   * When true, export the node using its absolute bounds (the same behavior
   * exposed by Figma REST image export via `use_absolute_bounds`). This clips
   * raster exports such as PNG to the node's logical bounds instead of the
   * rendered/tight bounds including overflow/effects.
   */
  clip?: boolean;
  depth?: number;
  maxNodes?: number;
  includeEmpty?: boolean;
  includePrototype?: boolean;
  maxScreens?: number;
  maxNodesPerScreen?: number;
  styleId?: string;
  animationStyleId?: string;
  animationStyleData?: Record<string, unknown>;
  field?: any;
  track?: any;
  timelineId?: string;
  duration?: number;
};

type ServerRequest = {
  type: RequestType;
  requestId: string;
  nodeIds?: string[];
  params?: ServerRequestParams;
};

type PluginResponse = {
  type: RequestType;
  requestId: string;
  data?: unknown;
  error?: string;
};

let cachedFallbackFileKey: string | null = null;

const generateFallbackFileKey = (): string => {
  const random = Math.random().toString(36).slice(2, 10);
  return `unsaved-${Date.now().toString(36)}-${random}`;
};

const getFileKey = (): string => {
  // figma.fileKey is available for saved files; otherwise we generate a
  // session-scoped fallback so unsaved files (and files with duplicate names)
  // still get a stable, unique identifier for this plugin instance.
  try {
    if (typeof figma.fileKey === "string" && figma.fileKey) {
      return figma.fileKey;
    }
  } catch {
    // fileKey may not be available in all contexts
  }
  if (!cachedFallbackFileKey) {
    cachedFallbackFileKey = generateFallbackFileKey();
    console.warn(
      `[figma-mcp-bridge] figma.fileKey unavailable for "${figma.root.name}". ` +
        `Using session fallback key "${cachedFallbackFileKey}". ` +
        `If you encounter this in a built plugin, please report at ` +
        `https://github.com/gethopp/figma-mcp-bridge/issues with steps to reproduce.`
    );
  }
  return cachedFallbackFileKey;
};

const sendStatus = () => {
  figma.ui.postMessage({
    type: "plugin-status",
    payload: {
      fileName: figma.root.name,
      fileKey: getFileKey(),
      selectionCount: figma.currentPage.selection.length,
    },
  });
};

const serializeVariableValue = (value: VariableValue): unknown => {
  if (typeof value === "object" && value !== null) {
    if ("type" in value && value.type === "VARIABLE_ALIAS") {
      return { type: "VARIABLE_ALIAS", id: value.id };
    }
    if ("r" in value && "g" in value && "b" in value) {
      // It's an RGB or RGBA color
      const color = value as RGBA;
      return {
        type: "COLOR",
        r: color.r,
        g: color.g,
        b: color.b,
        a: "a" in color ? color.a : 1,
      };
    }
  }
  return value;
};

const isSceneNode = (node: BaseNode | null): node is SceneNode =>
  node !== null && node.type !== "DOCUMENT" && node.type !== "PAGE";

const getSceneNodeById = async (nodeId: string): Promise<SceneNode> => {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!isSceneNode(node)) {
    throw new Error(`Node not found: ${nodeId}`);
  }
  return node;
};

/**
 * A node whose text can be edited: a TEXT node itself, or the text sublayer of
 * a FigJam STICKY / SHAPE_WITH_TEXT node. `node` is the outer scene node (for
 * id/name/position), `text` is the editable target.
 */
type TextTarget =
  | { kind: "text"; node: TextNode; text: TextNode }
  | { kind: "sublayer"; node: StickyNode | ShapeWithTextNode; text: TextSublayerNode };

const getTextTargetById = async (nodeId: string, toolName: string): Promise<TextTarget> => {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!isSceneNode(node)) {
    throw new Error(`Node not found: ${nodeId}`);
  }
  if (node.type === "TEXT") {
    return { kind: "text", node, text: node };
  }
  if (node.type === "STICKY" || node.type === "SHAPE_WITH_TEXT") {
    return { kind: "sublayer", node, text: node.text };
  }
  throw new Error(
    `${toolName} supports TEXT, STICKY, and SHAPE_WITH_TEXT nodes (got ${node.type}: ${nodeId})`
  );
};

const supportsChildren = (node: BaseNode): node is BaseNode & ChildrenMixin =>
  "appendChild" in node;

const isMotionNode = (node: SceneNode): node is SceneNode & MotionNodeMixin =>
  "applyAnimationStyle" in node;

const getParentNodeById = async (parentId: string): Promise<BaseNode & ChildrenMixin> => {
  const parent = await figma.getNodeByIdAsync(parentId);
  if (!parent || parent.type === "DOCUMENT" || !supportsChildren(parent)) {
    throw new Error(`Parent does not support children: ${parentId}`);
  }
  // Under `documentAccess: "dynamic-page"` a page's children are inaccessible
  // until the page is explicitly loaded, so every caller would otherwise have
  // to guard before appending.
  if (parent.type === "PAGE") {
    await parent.loadAsync();
  }
  return parent;
};

const parseHexColor = (hex: string): RGB => {
  const normalized = hex.trim().replace(/^#/, "");
  if (normalized.length !== 3 && normalized.length !== 6) {
    throw new Error(`Invalid hex color: ${hex}`);
  }

  const expanded =
    normalized.length === 3
      ? normalized
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : normalized;

  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }

  return {
    r: parseInt(expanded.slice(0, 2), 16) / 255,
    g: parseInt(expanded.slice(2, 4), 16) / 255,
    b: parseInt(expanded.slice(4, 6), 16) / 255,
  };
};

const setSolidFill = (
  node: SceneNode,
  fillHex: string,
  fillOpacity?: number,
  target: "fill" | "stroke" = "fill"
): void => {
  const paint: SolidPaint = {
    type: "SOLID",
    color: parseHexColor(fillHex),
    opacity: fillOpacity ?? 1,
  };

  if (target === "stroke") {
    if (!("strokes" in node)) {
      throw new Error(`Node does not support strokes: ${node.id}`);
    }
    (node as GeometryMixin & { strokes: ReadonlyArray<Paint> }).strokes = [paint];
    return;
  }

  if (!("fills" in node)) {
    throw new Error(`Node does not support fills: ${node.id}`);
  }
  (node as GeometryMixin & { fills: ReadonlyArray<Paint> }).fills = [paint];
};

type GradientStopInput = { position: number; hex: string; opacity?: number };
type GradientPaintType =
  "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND";

const buildGradientPaint = (
  paintType: GradientPaintType,
  stops: GradientStopInput[],
  transform: Transform | undefined,
  opacity: number | undefined
): GradientPaint => {
  const colorStops = stops.map((stop) => {
    const rgb = parseHexColor(stop.hex);
    return {
      position: stop.position,
      color: { r: rgb.r, g: rgb.g, b: rgb.b, a: stop.opacity ?? 1 },
    };
  });
  // Identity transform: [[1,0,0],[0,1,0]] (Figma-default, horizontal L→R).
  const gradientTransform: Transform = transform ?? [
    [1, 0, 0],
    [0, 1, 0],
  ];
  const paint: GradientPaint = {
    type: paintType,
    gradientStops: colorStops,
    gradientTransform,
    opacity: opacity ?? 1,
  };
  return paint;
};

const loadFontsForTextNode = async (node: TextNode | TextSublayerNode): Promise<void> => {
  const fonts = new Map<string, FontName>();

  if (node.characters.length > 0) {
    for (const font of node.getRangeAllFontNames(0, node.characters.length)) {
      fonts.set(`${font.family}::${font.style}`, font);
    }
  } else if (typeof node.fontName !== "symbol") {
    fonts.set(`${node.fontName.family}::${node.fontName.style}`, node.fontName);
  } else {
    throw new Error(
      `Cannot determine font for empty mixed-font text node: ${"id" in node ? node.id : "text sublayer"}`
    );
  }

  await Promise.all([...fonts.values()].map((font) => figma.loadFontAsync(font)));
};

const loadedFontsCache = new Set<string>();
const ensureFont = async (family: unknown, style: unknown, variationSettings?: unknown): Promise<FontName> => {
  const safeFamily = typeof family === "string" && family.trim() ? family : "Inter";
  const safeStyle = typeof style === "string" && style.trim() ? style : "Regular";
  const baseKey = `${safeFamily}:::${safeStyle}`;
  if (!loadedFontsCache.has(baseKey)) {
    try {
      await figma.loadFontAsync({ family: safeFamily, style: safeStyle });
      loadedFontsCache.add(baseKey);
    } catch (err) {
      if (safeFamily !== "Inter") {
        try {
          await figma.loadFontAsync({ family: "Inter", style: "Regular" });
          loadedFontsCache.add("Inter:::Regular");
          return { family: "Inter", style: "Regular" };
        } catch (fallbackErr) {}
      }
      throw err;
    }
  }
  const font: any = { family: safeFamily, style: safeStyle };
  if (variationSettings && typeof variationSettings === "object") {
    font.variationSettings = variationSettings;
  }
  return font;
};

const applyTextFill = (
  node: TextNode | TextSublayerNode,
  fillHex: string,
  fillOpacity?: number
): void => {
  node.fills = [
    {
      type: "SOLID",
      color: parseHexColor(fillHex),
      opacity: fillOpacity ?? 1,
    },
  ];
};

const positionNode = (node: SceneNode, x: unknown, y: unknown): void => {
  if ("x" in node && typeof x === "number") {
    node.x = x;
  }
  if ("y" in node && typeof y === "number") {
    node.y = y;
  }
};

const resizeNodeIfSupported = (node: SceneNode, width: unknown, height: unknown): void => {
  if (typeof width !== "number" && typeof height !== "number") {
    return;
  }
  if (!("resize" in node) || typeof node.resize !== "function") {
    throw new Error(`Node does not support resizing: ${node.id}`);
  }
  const nextWidth = typeof width === "number" ? width : node.width;
  const nextHeight = typeof height === "number" ? height : node.height;
  node.resize(nextWidth, nextHeight);
};

const appendToParentIfProvided = async (node: SceneNode, parentId: unknown): Promise<void> => {
  if (typeof parentId !== "string") {
    return;
  }
  const parent = await getParentNodeById(parentId);
  parent.appendChild(node);
};

const decodeBase64ToBytes = (base64: string): Uint8Array => {
  try {
    return figma.base64Decode(base64);
  } catch {
    throw new Error("Invalid base64 image payload");
  }
};

const isFigJam = (): boolean => figma.editorType === "figjam";

/**
 * Guards the FigJam-only `figma.create*` helpers. Returns a clear error when the
 * plugin is running outside FigJam or when the installed typings expose the API
 * but the loaded plugin build does not (e.g. a manifest whose `editorType` omits
 * "figjam"), which otherwise surfaces as an opaque "not a function".
 */
const requireFigJamApi = (toolName: string, apiName: string, api: unknown): void => {
  if (!isFigJam()) {
    throw new Error(`${toolName} is only available in FigJam`);
  }
  if (typeof api !== "function") {
    throw new Error(
      `${toolName} unavailable: figma.${apiName} is missing. Run the plugin in FigJam with "figjam" in the manifest editorType.`
    );
  }
};

const EDIT_REQUEST_TYPES = new Set<RequestType>([
  "build_tree",
  "create_component",
  "create_component_set",
  "create_instance",
  "create_variables",
  "bind_variables",
  "create_styles",
  "apply_styles",
  "set_node_visibility",
  "set_text_content",
  "set_text_properties",
  "set_node_properties",
  "set_solid_fill",
  "set_gradient_fill",
  "set_effects",
  "set_3d",
  "set_stroke_properties",
  "set_auto_layout",
  "create_page",
  "create_frame",
  "create_text",
  "create_shape",
  "create_image",
  "create_svg",
  "create_sticky",
  "create_connector",
  "create_section",
  "create_shape_with_text",
  "import_html_layers",
  "batch_execute",
  "patch_nodes",
  "duplicate_nodes",
  "duplicate_with_offset",
  "fit_to_content",
  "distribute_horizontally",
  "distribute_vertically",
  "align_to_grid",
  "place_below",
  "place_right_of",
  "reparent_nodes",
  "group_nodes",
  "ungroup_node",
  "delete_nodes",
  "run_script",
  "set_reactions",
  "apply_animation_style",
  "remove_animation_style",
  "apply_manual_keyframe_track",
  "remove_manual_keyframe_track",
  "set_timeline_duration",
]);

const requireEditorMode = (toolName: RequestType): void => {
  // Dev Mode is read-only — every figma.create*/setter throws at runtime there,
  // and the resulting errors are confusing. Reject up front with a clear hint.
  if (figma.editorType === "dev") {
    throw new Error(
      `${toolName} requires the plugin to be opened in Figma's design editor (Dev Mode is read-only). Switch to the design editor and re-run.`
    );
  }
};

const requirePrototypes = (toolName: string): void => {
  if (isFigJam()) {
    throw new Error(`${toolName} is not available in FigJam (FigJam files have no prototypes)`);
  }
};

/** Read-only geometry, deliberately independent of screenshot export. */
async function getLayoutTree(rootId: string, maxNodes = 2000) {
  const root = await figma.getNodeByIdAsync(rootId);
  if (!root || root.type === "DOCUMENT" || root.type === "PAGE")
    throw new Error("Scene root required");
  const nodes: unknown[] = [];
  let truncated = false;
  function visit(node: SceneNode, depth: number) {
    if (nodes.length >= maxNodes || depth > 100) {
      truncated = true;
      return;
    }
    nodes.push({
      id: node.id,
      parentId: node.parent?.id,
      name: node.name,
      type: node.type,
      visible: node.visible,
      localSize: { width: node.width, height: node.height },
      absoluteTransform: node.absoluteTransform,
      absoluteBoundingBox: node.absoluteBoundingBox,
      absoluteRenderBounds: "absoluteRenderBounds" in node ? node.absoluteRenderBounds : null,
      clipsContent: "clipsContent" in node ? node.clipsContent : false,
    });
    if ("children" in node) for (const child of node.children) visit(child, depth + 1);
  }
  visit(root, 0);
  return {
    schemaVersion: 1,
    snapshotId: new Date().toISOString(),
    atomicWithScreenshot: false,
    fileKey: figma.fileKey ?? null,
    fileName: figma.root.name,
    pageId: figma.currentPage.id,
    rootId,
    truncated,
    nodes,
    capture: {
      coordinateSpace: "document-absolute",
      window: root.absoluteBoundingBox,
      exportSettings: {
        format: "PNG",
        contentsOnly: true,
        useAbsoluteBounds: true,
        constraint: { type: "SCALE", value: 1 },
      },
      dimensionsAreMeasuredFromImage: false,
      clipping:
        "Rectangles are layout AABBs; ancestor masks and painted visibility are not evaluated.",
    },
  };
}



const highlightNodesOnCanvas = async (nodes) => {
  if (!Array.isArray(nodes) || nodes.length === 0) return;
  try {
    const validNodes = nodes.filter(n => n && n.type !== "DOCUMENT" && n.type !== "PAGE");
    if (validNodes.length === 0) return;

    // Find the page containing these nodes
    let targetPage = null;
    let curr = validNodes[0];
    while (curr) {
      if (curr.type === "PAGE") {
        targetPage = curr;
        break;
      }
      curr = curr.parent;
    }

    if (targetPage && targetPage.id !== figma.currentPage.id) {
      await figma.setCurrentPageAsync(targetPage);
    }

    // Highlight nodes via selection without changing viewport zoom/pan
    figma.currentPage.selection = validNodes;
  } catch (e) {
    // Safe fallback
  }
};

const getNodeSnapshot = (node) => {
  if (!node || node.type === "DOCUMENT" || node.type === "PAGE") return null;
  const snap = {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible,
    opacity: node.opacity,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height
  };
  if ("fills" in node) {
    snap.fills = node.fills === figma.mixed ? "MIXED" : node.fills;
  }
  if ("strokes" in node) {
    snap.strokes = node.strokes === figma.mixed ? "MIXED" : node.strokes;
  }
  if ("strokeWeight" in node) {
    snap.strokeWeight = node.strokeWeight === figma.mixed ? "MIXED" : node.strokeWeight;
  }
  if ("strokeAlign" in node) {
    snap.strokeAlign = node.strokeAlign === figma.mixed ? "MIXED" : node.strokeAlign;
  }
  if (node.type === "TEXT") {
    snap.characters = node.characters;
    snap.fontSize = node.fontSize === figma.mixed ? "MIXED" : node.fontSize;
    snap.fontName = node.fontName === figma.mixed ? "MIXED" : node.fontName;
    snap.lineHeight = node.lineHeight === figma.mixed ? "MIXED" : node.lineHeight;
    snap.letterSpacing = node.letterSpacing === figma.mixed ? "MIXED" : node.letterSpacing;
    snap.textAlignHorizontal = node.textAlignHorizontal;
    snap.textAlignVertical = node.textAlignVertical;
    if ("leadingTrim" in node) snap.leadingTrim = node.leadingTrim;
  }
  return snap;
};

const getNodeThumbnail = async (nodeId, scale = 0.25) => {
  try {
    const node = await getSceneNodeById(nodeId);
    if (!("exportAsync" in node)) return null;
    const safeScale = typeof scale === "number" && scale > 0 && scale <= 2 ? scale : 0.25;
    const bytes = await node.exportAsync({
      format: "PNG",
      constraint: { type: "SCALE", value: safeScale }
    });
    return figma.base64Encode(bytes);
  } catch (e) {
    return null;
  }
};

// ---- Performance switches (set to true to bring the old behaviour back) ----
const SKIP_INVISIBLE_INSTANCE_CHILDREN = false;
const AUTO_HIGHLIGHT_ON_REQUEST = false;

const BATCH_REFERENCE_PATTERN = /^\$([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_]+))?$/;

// Replaces "$alias" / "$alias.field" strings with values produced by earlier batch operations.
const resolveBatchReferences = (value, referenceMap) => {
  if (typeof value === "string") {
    const match = BATCH_REFERENCE_PATTERN.exec(value);
    if (!match) {
      return value;
    }
    const [, alias, fieldName] = match;
    if (!referenceMap.has(alias)) {
      throw new Error(`Unknown batch reference: ${value}`);
    }
    const referencedData = referenceMap.get(alias);
    if (fieldName) {
      return referencedData?.[fieldName];
    }
    return referencedData?.nodeId ?? referencedData?.pageId ?? referencedData?.id;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveBatchReferences(item, referenceMap));
  }
  if (value && typeof value === "object") {
    const resolvedObject = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      resolvedObject[key] = resolveBatchReferences(nestedValue, referenceMap);
    }
    return resolvedObject;
  }
  return value;
};

const BUILD_TREE_TOOL_BY_TYPE = {
  FRAME: "create_frame",
  TEXT: "create_text",
  RECTANGLE: "create_shape",
  ELLIPSE: "create_shape",
  LINE: "create_shape",
  COMPONENT: "create_frame",
  INSTANCE: "create_instance"
};
const BUILD_TREE_MAX_NODES = 500;

// ---- 3D perspective (Figma beta API: scene3d, transform3d, transformOrigin) ----
const FIXED_ORDER_3D_FIELDS = ["translateZ", "rotateX", "rotateY", "rotateZ"];

const parseTransformOriginAxis = (rawAxisValue, axisName) => {
  if (typeof rawAxisValue === "number" && Number.isFinite(rawAxisValue)) {
    return { unit: "PERCENT", value: rawAxisValue };
  }
  if (
    rawAxisValue &&
    typeof rawAxisValue === "object" &&
    Number.isFinite(rawAxisValue.value) &&
    (rawAxisValue.unit === "PIXELS" || rawAxisValue.unit === "PERCENT")
  ) {
    return { unit: rawAxisValue.unit, value: rawAxisValue.value };
  }
  throw new Error(`transformOrigin.${axisName} must be a number (percent) or { unit: "PIXELS"|"PERCENT", value }`);
};

const apply3dSettings = (node, settings) => {
  const applied = {};
  const wantsTransform = settings.transform3d !== void 0;
  const wantsOrigin = settings.transformOrigin !== void 0;
  const wantsScene = settings.scene3d !== void 0;
  const wantsParentPerspective = typeof settings.parentPerspective === "number";
  if ((wantsTransform || wantsOrigin) && !("transform3d" in node)) {
    throw new Error(
      `Node does not support 3D transforms: ${node.id} (${node.type}). The 3D API is in beta and needs a recent Figma desktop app.`
    );
  }
  if (wantsScene && !("scene3d" in node)) {
    throw new Error(`Only FRAME, COMPONENT and INSTANCE nodes can hold scene3d (perspective): ${node.id} (${node.type})`);
  }

  if (wantsTransform) {
    const rawTransform = settings.transform3d;
    if (rawTransform === null || rawTransform.type === "NONE") {
      node.transform3d = { type: "NONE" };
    } else {
      if (typeof rawTransform !== "object") {
        throw new Error("transform3d must be an object, or null to remove it");
      }
      const currentTransform = node.transform3d;
      const baseTransform =
        currentTransform && currentTransform.type === "FIXED_ORDER"
          ? currentTransform
          : { translateZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0 };
      const nextTransform = { type: "FIXED_ORDER" };
      for (const fieldName of FIXED_ORDER_3D_FIELDS) {
        const fieldValue = rawTransform[fieldName] === void 0 ? baseTransform[fieldName] : rawTransform[fieldName];
        if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue)) {
          throw new Error(`transform3d.${fieldName} must be a finite number`);
        }
        nextTransform[fieldName] = fieldValue;
      }
      const nextBackfaceVisible =
        rawTransform.backfaceVisible === void 0 ? baseTransform.backfaceVisible : rawTransform.backfaceVisible;
      if (nextBackfaceVisible !== void 0) {
        nextTransform.backfaceVisible = Boolean(nextBackfaceVisible);
      }
      const nextVisible = rawTransform.visible === void 0 ? baseTransform.visible : rawTransform.visible;
      if (nextVisible !== void 0) {
        nextTransform.visible = Boolean(nextVisible);
      }
      node.transform3d = nextTransform;
    }
    applied.transform3d = readTransform3dForOutput(node) ?? { type: "NONE" };
  }

  if (wantsOrigin) {
    const rawOrigin = settings.transformOrigin;
    if (!rawOrigin || typeof rawOrigin !== "object") {
      throw new Error("transformOrigin must be { x, y }");
    }
    node.transformOrigin = {
      x: parseTransformOriginAxis(rawOrigin.x === void 0 ? 50 : rawOrigin.x, "x"),
      y: parseTransformOriginAxis(rawOrigin.y === void 0 ? 50 : rawOrigin.y, "y")
    };
    applied.transformOrigin = node.transformOrigin;
  }

  if (wantsScene) {
    const rawScene = settings.scene3d;
    if (rawScene === null) {
      node.scene3d = null;
      applied.scene3d = null;
    } else {
      if (typeof rawScene !== "object") {
        throw new Error("scene3d must be an object, or null to remove it");
      }
      const currentScene = node.scene3d ?? { perspective: -1, preserve3d: false };
      const nextPerspective = rawScene.perspective === void 0 ? currentScene.perspective : rawScene.perspective;
      if (typeof nextPerspective !== "number" || !Number.isFinite(nextPerspective)) {
        throw new Error("scene3d.perspective must be a finite number (pixels; -1 turns perspective off)");
      }
      const nextScene = {
        perspective: nextPerspective,
        preserve3d: rawScene.preserve3d === void 0 ? Boolean(currentScene.preserve3d) : Boolean(rawScene.preserve3d)
      };
      const nextSceneVisible = rawScene.visible === void 0 ? currentScene.visible : rawScene.visible;
      if (nextSceneVisible !== void 0) {
        nextScene.visible = Boolean(nextSceneVisible);
      }
      node.scene3d = nextScene;
      applied.scene3d = node.scene3d;
    }
  }

  if (wantsParentPerspective) {
    const parentNode = node.parent;
    if (!parentNode || !("scene3d" in parentNode)) {
      throw new Error(`parentPerspective needs a FRAME, COMPONENT or INSTANCE parent: ${node.id}`);
    }
    const currentParentScene = parentNode.scene3d ?? { perspective: -1, preserve3d: false };
    parentNode.scene3d = { ...currentParentScene, perspective: settings.parentPerspective };
    applied.parentScene3d = { parentId: parentNode.id, ...(parentNode.scene3d ?? { perspective: -1 }) };
  }
  return applied;
};

const has3dSettings = (spec) =>
  spec.transform3d !== void 0 ||
  spec.transformOrigin !== void 0 ||
  spec.scene3d !== void 0 ||
  spec.parentPerspective !== void 0;

// Creates one node of a build_tree spec and then all of its children, depth first.
const buildTreeNode = async (nodeSpec, parentId, createdNodes, requestId, variableCache) => {
  if (!nodeSpec || typeof nodeSpec !== "object") {
    throw new Error("build_tree: every node must be an object");
  }
  if (createdNodes.length >= BUILD_TREE_MAX_NODES) {
    throw new Error(`build_tree: more than ${BUILD_TREE_MAX_NODES} nodes in one call`);
  }
  const {
    type: rawType,
    children: childSpecs,
    layoutSizingHorizontal,
    layoutSizingVertical,
    styles: styleReferences,
    variables: variableReferences,
    transform3d: transform3dSpec,
    transformOrigin: transformOriginSpec,
    scene3d: scene3dSpec,
    ...createParams
  } = nodeSpec;
  const nodeType = String(rawType ?? "FRAME").toUpperCase();
  const createToolName = BUILD_TREE_TOOL_BY_TYPE[nodeType];
  if (!createToolName) {
    throw new Error(`build_tree: unsupported node type "${rawType}"`);
  }
  if (createToolName === "create_shape") {
    createParams.shapeType = nodeType;
  }
  if (parentId) {
    createParams.parentId = parentId;
  }
  const createResponse = await handleRequest({
    type: createToolName,
    requestId,
    params: createParams
  });
  if (createResponse.error) {
    throw new Error(`build_tree [${nodeSpec.name ?? nodeType}]: ${createResponse.error}`);
  }
  let createdNodeId = createResponse.data.nodeId;
  if (nodeType === "COMPONENT") {
    const frameToConvert = await getSceneNodeById(createdNodeId);
    createdNodeId = figma.createComponentFromNode(frameToConvert).id;
  }
  createdNodes.push({
    id: createdNodeId,
    name: createResponse.data.nodeName,
    type: nodeType,
    parentId: parentId ?? createResponse.data.parentId
  });
  if (layoutSizingHorizontal || layoutSizingVertical) {
    const createdNode = await getSceneNodeById(createdNodeId);
    if (layoutSizingHorizontal) {
      createdNode.layoutSizingHorizontal = layoutSizingHorizontal;
    }
    if (layoutSizingVertical) {
      createdNode.layoutSizingVertical = layoutSizingVertical;
    }
  }
  if (styleReferences || variableReferences) {
    const linkedNode = await getSceneNodeById(createdNodeId);
    await applyStyleReferencesToNode(linkedNode, styleReferences);
    await applyVariableReferencesToNode(linkedNode, variableReferences, variableCache);
  }
  const threeDimensionalSpec = {
    transform3d: transform3dSpec,
    transformOrigin: transformOriginSpec,
    scene3d: scene3dSpec
  };
  // Applied after children exist, so a frame can get perspective once its content is in place.
  const deferredThreeDimensionalNodeId = has3dSettings(threeDimensionalSpec) ? createdNodeId : null;
  if (Array.isArray(childSpecs)) {
    for (const childSpec of childSpecs) {
      await buildTreeNode(childSpec, createdNodeId, createdNodes, requestId, variableCache);
    }
  }
  if (deferredThreeDimensionalNodeId) {
    apply3dSettings(await getSceneNodeById(deferredThreeDimensionalNodeId), threeDimensionalSpec);
  }
  return createdNodeId;
};

const getCompactSnapshot = (node) => {
  if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
    return null;
  }
  const compactSnapshot = {
    id: node.id,
    name: node.name,
    type: node.type,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height
  };
  if (node.type === "TEXT") {
    compactSnapshot.characters = node.characters;
  }
  return compactSnapshot;
};

// ---- Screenshot feedback, design links, components, variables and styles (v2) ----
const FEEDBACK_SCREENSHOT_MAX_SIDE = 800;

const findTopLevelAncestor = (node) => {
  let currentNode = node;
  while (currentNode.parent && currentNode.parent.type !== "PAGE" && currentNode.parent.type !== "DOCUMENT") {
    currentNode = currentNode.parent;
  }
  return currentNode;
};

// Small JPG of a node so the agent can see the result without an extra round trip.
const captureFeedbackScreenshot = async (node, maxSide) => {
  if (!node || !("exportAsync" in node)) {
    return null;
  }
  const longestSide = Math.max(node.width || 1, node.height || 1);
  const sideLimit = typeof maxSide === "number" && maxSide > 0 ? maxSide : FEEDBACK_SCREENSHOT_MAX_SIDE;
  const exportScale = Math.min(4, Math.max(0.01, Math.min(1, sideLimit / longestSide)));
  const imageBytes = await node.exportAsync({
    format: "JPG",
    constraint: { type: "SCALE", value: exportScale }
  });
  return {
    nodeId: node.id,
    nodeName: node.name,
    mimeType: "image/jpeg",
    scale: exportScale,
    base64: figma.base64Encode(imageBytes)
  };
};

// returnScreenshot: true | { nodeId?, maxSide?, topLevel? }. Never throws: a failed preview must not fail the edit.
const captureScreenshotForOption = async (rawOption, fallbackNodeId, useTopLevelByDefault) => {
  const option = rawOption === true ? {} : rawOption && typeof rawOption === "object" ? rawOption : null;
  if (!option) {
    return null;
  }
  const targetNodeId = typeof option.nodeId === "string" ? option.nodeId : fallbackNodeId;
  if (!targetNodeId) {
    return null;
  }
  try {
    const targetNode = await getSceneNodeById(targetNodeId);
    const useTopLevel = typeof option.topLevel === "boolean" ? option.topLevel : useTopLevelByDefault;
    const nodeToCapture = useTopLevel ? findTopLevelAncestor(targetNode) : targetNode;
    return await captureFeedbackScreenshot(nodeToCapture, option.maxSide);
  } catch (screenshotError) {
    return null;
  }
};

const designLinkStyleNames = new Map();
const getDesignLinkStyleName = async (styleId) => {
  if (!designLinkStyleNames.has(styleId)) {
    const style = await figma.getStyleByIdAsync(styleId).catch(() => null);
    designLinkStyleNames.set(styleId, style ? style.name : styleId);
  }
  return designLinkStyleNames.get(styleId);
};
const designLinkVariableNames = new Map();
const getDesignLinkVariableName = async (variableId) => {
  if (!designLinkVariableNames.has(variableId)) {
    const variable = await figma.variables.getVariableByIdAsync(variableId).catch(() => null);
    designLinkVariableNames.set(variableId, variable ? variable.name : variableId);
  }
  return designLinkVariableNames.get(variableId);
};

// Which styles, variables and component a node is linked to (empty object when none).
const describeDesignLinks = async (node) => {
  const links = {};
  const styleFields = {
    fillStyleId: "fillStyle",
    strokeStyleId: "strokeStyle",
    textStyleId: "textStyle",
    effectStyleId: "effectStyle",
    gridStyleId: "gridStyle"
  };
  for (const [styleField, outputName] of Object.entries(styleFields)) {
    const styleId = node[styleField];
    if (typeof styleId === "string" && styleId !== "") {
      links[outputName] = await getDesignLinkStyleName(styleId);
    }
  }
  const boundVariables = node.boundVariables;
  if (boundVariables && typeof boundVariables === "object") {
    const variableNamesByField = {};
    for (const [fieldName, aliasOrList] of Object.entries(boundVariables)) {
      const aliasList = Array.isArray(aliasOrList) ? aliasOrList : [aliasOrList];
      const variableNames = [];
      for (const alias of aliasList) {
        if (alias && typeof alias.id === "string") {
          variableNames.push(await getDesignLinkVariableName(alias.id));
        }
      }
      if (variableNames.length > 0) {
        variableNamesByField[fieldName] = variableNames.length === 1 ? variableNames[0] : variableNames;
      }
    }
    if (Object.keys(variableNamesByField).length > 0) {
      links.variables = variableNamesByField;
    }
  }
  if (node.type === "INSTANCE") {
    const mainComponent = await node.getMainComponentAsync().catch(() => null);
    if (mainComponent) {
      links.component = { id: mainComponent.id, name: mainComponent.name };
    }
    if (node.componentProperties && Object.keys(node.componentProperties).length > 0) {
      links.componentProperties = Object.fromEntries(
        Object.entries(node.componentProperties).map(([propertyName, property]) => [propertyName, property.value])
      );
    }
  }
  if (node.type === "COMPONENT") {
    links.isComponent = true;
    links.componentKey = node.key;
  }
  return links;
};

const describeLayoutSettings = (node) => {
  if (!("layoutMode" in node) || node.layoutMode === "NONE") {
    return null;
  }
  return {
    layoutMode: node.layoutMode,
    itemSpacing: node.itemSpacing,
    padding: [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft],
    primaryAxisAlignItems: node.primaryAxisAlignItems,
    counterAxisAlignItems: node.counterAxisAlignItems,
    sizingHorizontal: node.layoutSizingHorizontal,
    sizingVertical: node.layoutSizingVertical
  };
};

const parseColorWithAlpha = (rawColor) => {
  if (rawColor && typeof rawColor === "object") {
    return { r: rawColor.r, g: rawColor.g, b: rawColor.b, a: typeof rawColor.a === "number" ? rawColor.a : 1 };
  }
  const normalizedHex = String(rawColor).trim().replace(/^#/, "");
  if (normalizedHex.length === 8) {
    const rgbPart = parseHexColor(normalizedHex.slice(0, 6));
    return { ...rgbPart, a: parseInt(normalizedHex.slice(6, 8), 16) / 255 };
  }
  return { ...parseHexColor(normalizedHex), a: 1 };
};

const toVariableValue = (variableType, rawValue) => {
  switch (variableType) {
    case "COLOR":
      return parseColorWithAlpha(rawValue);
    case "FLOAT":
      return Number(rawValue);
    case "BOOLEAN":
      return Boolean(rawValue);
    default:
      return String(rawValue);
  }
};

const loadAllLocalVariables = async () => {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const loadedVariables = [];
  for (const collection of collections) {
    for (const variableId of collection.variableIds) {
      const variable = await figma.variables.getVariableByIdAsync(variableId);
      if (variable) {
        loadedVariables.push({ variable, collection });
      }
    }
  }
  return loadedVariables;
};

const normalizeLineHeightValue = (rawLineHeight) => {
  if (rawLineHeight === "AUTO" || (rawLineHeight && rawLineHeight.unit === "AUTO")) {
    return { unit: "AUTO" };
  }
  if (typeof rawLineHeight === "number") {
    return { unit: "PIXELS", value: rawLineHeight };
  }
  return rawLineHeight;
};
const normalizeLetterSpacingValue = (rawLetterSpacing) => {
  if (typeof rawLetterSpacing === "number") {
    return { unit: "PERCENT", value: rawLetterSpacing };
  }
  return rawLetterSpacing;
};

const localStyleListersByKind = {
  PAINT: () => figma.getLocalPaintStylesAsync(),
  TEXT: () => figma.getLocalTextStylesAsync(),
  EFFECT: () => figma.getLocalEffectStylesAsync()
};
const findLocalStyleByName = async (styleKind, styleName) => {
  const localStyles = await localStyleListersByKind[styleKind]();
  return localStyles.find((style) => style.name === styleName) ?? null;
};
// Accepts a style ID ("S:...") or the exact name of a local style.
const resolveStyleId = async (styleKind, idOrName) => {
  if (typeof idOrName !== "string" || idOrName === "") {
    return null;
  }
  if (/^S:/.test(idOrName)) {
    return idOrName;
  }
  const style = await findLocalStyleByName(styleKind, idOrName);
  if (!style) {
    throw new Error(`Local ${styleKind.toLowerCase()} style not found: ${idOrName}`);
  }
  return style.id;
};

const applyStyleReferencesToNode = async (node, styleReferences) => {
  if (!styleReferences || typeof styleReferences !== "object") {
    return;
  }
  if (styleReferences.fill !== undefined) {
    await node.setFillStyleIdAsync(await resolveStyleId("PAINT", styleReferences.fill) ?? "");
  }
  if (styleReferences.stroke !== undefined) {
    await node.setStrokeStyleIdAsync(await resolveStyleId("PAINT", styleReferences.stroke) ?? "");
  }
  if (styleReferences.effect !== undefined) {
    await node.setEffectStyleIdAsync(await resolveStyleId("EFFECT", styleReferences.effect) ?? "");
  }
  if (styleReferences.text !== undefined) {
    if (node.type !== "TEXT") {
      throw new Error(`Text style can only be applied to TEXT nodes (got ${node.type}: ${node.id})`);
    }
    const textStyleId = await resolveStyleId("TEXT", styleReferences.text);
    if (textStyleId) {
      const textStyle = await figma.getStyleByIdAsync(textStyleId);
      if (textStyle) {
        await figma.loadFontAsync(textStyle.fontName);
      }
    }
    await node.setTextStyleIdAsync(textStyleId ?? "");
  }
};

const bindVariableToNodeField = async (node, fieldName, variable, paintIndex) => {
  if (fieldName === "fills" || fieldName === "strokes") {
    const paints = [...node[fieldName]];
    if (paints.length === 0 && variable) {
      paints.push({ type: "SOLID", color: { r: 0, g: 0, b: 0 } });
    }
    const targetPaint = paints[paintIndex];
    if (!targetPaint) {
      throw new Error(`${fieldName}[${paintIndex}] does not exist on ${node.id}`);
    }
    // setBoundVariableForPaint returns a paint with opacity reset to 1, so carry the original opacity over.
    const boundPaint = figma.variables.setBoundVariableForPaint(targetPaint, "color", variable);
    paints[paintIndex] = {
      ...boundPaint,
      opacity: typeof targetPaint.opacity === "number" ? targetPaint.opacity : 1
    };
    node[fieldName] = paints;
    return;
  }
  node.setBoundVariable(fieldName, variable);
};

const applyVariableReferencesToNode = async (node, variableReferences, allVariablesPromiseHolder) => {
  if (!variableReferences || typeof variableReferences !== "object") {
    return;
  }
  if (!allVariablesPromiseHolder.value) {
    allVariablesPromiseHolder.value = loadAllLocalVariables();
  }
  const allVariables = await allVariablesPromiseHolder.value;
  for (const [fieldName, variableNameOrId] of Object.entries(variableReferences)) {
    const matchedEntry = allVariables.find(
      (entry) => entry.variable.id === variableNameOrId || entry.variable.name === variableNameOrId
    );
    if (!matchedEntry) {
      throw new Error(`Variable not found: ${variableNameOrId}`);
    }
    await bindVariableToNodeField(node, fieldName, matchedEntry.variable, 0);
  }
};

const handleRequest = async (request: ServerRequest): Promise<PluginResponse> => {
  try {
    if (EDIT_REQUEST_TYPES.has(request.type)) {
      requireEditorMode(request.type);
    }
    switch (request.type) {
      case "find_nodes": {
        const params = request.params ?? {};
        let root = figma.currentPage;
        if (typeof params.parentId === "string") {
          const foundRoot = await figma.getNodeByIdAsync(params.parentId);
          if (foundRoot && "findAll" in foundRoot) {
            root = foundRoot;
          }
        }
        const maxResults = typeof params.limit === "number" ? Math.min(Math.max(1, params.limit), 200) : 50;
        const targetName = typeof params.name === "string" ? params.name.toLowerCase() : null;
        const targetType = typeof params.type === "string" ? params.type.toUpperCase() : null;
        const textQuery = typeof params.query === "string" ? params.query.toLowerCase() : null;

        const results = [];
        const matchesFilters = (node) => {
          if (targetType && node.type !== targetType) return false;
          if (targetName && !node.name.toLowerCase().includes(targetName)) return false;
          if (textQuery) {
            if (node.type === "TEXT") {
              if (!node.characters.toLowerCase().includes(textQuery)) return false;
            } else if ("characters" in node) {
              if (!String(node.characters || "").toLowerCase().includes(textQuery)) return false;
            } else {
              return false;
            }
          }
          return true;
        };
        const pushResult = (node) => {
          results.push({
            id: node.id,
            name: node.name,
            type: node.type,
            parentId: node.parent?.id,
            bounds: getBounds(node),
            characters: node.type === "TEXT" ? node.characters : void 0
          });
        };

        let typedCandidates = null;
        if (targetType && "findAllWithCriteria" in root) {
          try {
            typedCandidates = root.findAllWithCriteria({ types: [targetType] });
          } catch (criteriaError) {
            typedCandidates = null;
          }
        }
        if (typedCandidates) {
          for (const node of typedCandidates) {
            if (results.length >= maxResults) break;
            if (matchesFilters(node)) pushResult(node);
          }
        } else {
          // Depth-first walk that stops as soon as enough nodes are found.
          const pendingNodes = "children" in root ? [...root.children].reverse() : [];
          while (pendingNodes.length > 0 && results.length < maxResults) {
            const node = pendingNodes.pop();
            if (matchesFilters(node)) pushResult(node);
            if ("children" in node) {
              for (let childIndex = node.children.length - 1; childIndex >= 0; childIndex--) {
                pendingNodes.push(node.children[childIndex]);
              }
            }
          }
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            totalFound: results.length,
            nodes: results
          }
        };
      }

      case "get_slim_summary": {
        const params = request.params ?? {};
        let root = figma.currentPage;
        const rootNodeId = request.nodeIds?.[0] ?? params.nodeId;
        if (typeof rootNodeId === "string") {
          const found = await figma.getNodeByIdAsync(rootNodeId);
          if (found) root = found;
        }
        const maxDepth = typeof params.depth === "number" ? Math.max(1, params.depth) : 2;

        const serializeSlim = (node, curDepth) => {
          const item = {
            id: node.id,
            name: node.name,
            type: node.type,
            bounds: getBounds(node),
            visible: node.visible
          };
          if (node.type === "TEXT") {
            item.characters = node.characters;
          }
          if ("children" in node && Array.isArray(node.children)) {
            const children = node.children;
            item.childCount = children.length;
            if (curDepth < maxDepth) {
              item.children = children.map((c) => serializeSlim(c, curDepth + 1));
            }
          }
          return item;
        };

        return {
          type: request.type,
          requestId: request.requestId,
          data: serializeSlim(root, 0)
        };
      }

      case "batch_execute": {
        const params = request.params ?? {};
        const operations = Array.isArray(params.operations) ? params.operations : [];
        const continueOnError = params.continueOnError === true;
        const referenceMap = new Map();
        const results = [];
        let failedAtIndex = null;
        for (let operationIndex = 0; operationIndex < operations.length; operationIndex++) {
          const operation = operations[operationIndex];
          if (!operation || typeof operation !== "object") continue;
          const toolName = operation.tool || operation.type;
          try {
            const subRequest = {
              type: toolName,
              requestId: request.requestId,
              params: resolveBatchReferences(operation.params || {}, referenceMap)
            };
            if (operation.nodeIds !== void 0) {
              subRequest.nodeIds = resolveBatchReferences(operation.nodeIds, referenceMap);
            }
            const subResponse = await handleRequest(subRequest);
            if (subResponse?.error) {
              throw new Error(subResponse.error);
            }
            const subData = subResponse?.data ?? subResponse;
            if (typeof operation.as === "string" && operation.as) {
              referenceMap.set(operation.as, subData);
            }
            results.push(subData);
          } catch (operationError) {
            results.push({
              error: operationError instanceof Error ? operationError.message : String(operationError),
              operationIndex,
              tool: toolName
            });
            if (!continueOnError) {
              failedAtIndex = operationIndex;
              break;
            }
          }
        }
        if (params.highlight !== false) {
          const createdNodeIds = [];
          for (const resultItem of results) {
            if (resultItem && typeof resultItem.nodeId === "string") {
              createdNodeIds.push(resultItem.nodeId);
            }
          }
          if (createdNodeIds.length > 0) {
            const createdNodes = await Promise.all(
              createdNodeIds.slice(-50).map((id) => getSceneNodeById(id).catch(() => null))
            );
            await highlightNodesOnCanvas(createdNodes.filter(Boolean));
          }
        }
        let lastCreatedNodeId = null;
        for (let resultIndex = results.length - 1; resultIndex >= 0; resultIndex--) {
          if (results[resultIndex] && typeof results[resultIndex].nodeId === "string") {
            lastCreatedNodeId = results[resultIndex].nodeId;
            break;
          }
        }
        const batchScreenshot = await captureScreenshotForOption(params.returnScreenshot, lastCreatedNodeId, true);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            count: results.length,
            failedAtIndex,
            results,
            ...(batchScreenshot ? { screenshot: batchScreenshot } : {})
          }
        };
      }

      case "build_tree": {
        const params = request.params ?? {};
        const treeSpec = params.tree;
        if (!treeSpec || typeof treeSpec !== "object") {
          throw new Error("tree is required for build_tree");
        }
        const createdNodes = [];
        const rootNodeId = await buildTreeNode(
          treeSpec,
          typeof params.parentId === "string" ? params.parentId : void 0,
          createdNodes,
          request.requestId,
          { value: null }
        );
        if (typeof params.x === "number" || typeof params.y === "number") {
          const rootNode = await getSceneNodeById(rootNodeId);
          positionNode(rootNode, params.x, params.y);
        }
        if (params.highlight !== false) {
          const rootNodeForHighlight = await getSceneNodeById(rootNodeId).catch(() => null);
          if (rootNodeForHighlight) {
            await highlightNodesOnCanvas([rootNodeForHighlight]);
          }
        }
        const treeScreenshot = await captureScreenshotForOption(params.returnScreenshot, rootNodeId, false);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            rootId: rootNodeId,
            count: createdNodes.length,
            nodes: createdNodes,
            ...(treeScreenshot ? { screenshot: treeScreenshot } : {})
          }
        };
      }

      case "create_component": {
        const params = request.params ?? {};
        const sourceNodeIds = request.nodeIds ?? params.nodeIds;
        const createdComponents = [];
        if (Array.isArray(sourceNodeIds) && sourceNodeIds.length > 0) {
          for (const sourceNodeId of sourceNodeIds) {
            const sourceNode = await getSceneNodeById(sourceNodeId);
            createdComponents.push(
              sourceNode.type === "COMPONENT" ? sourceNode : figma.createComponentFromNode(sourceNode)
            );
          }
          if (typeof params.name === "string" && createdComponents.length === 1) {
            createdComponents[0].name = params.name;
          }
        } else {
          const emptyComponent = figma.createComponent();
          if (typeof params.name === "string") {
            emptyComponent.name = params.name;
          }
          emptyComponent.resize(
            typeof params.width === "number" ? params.width : 100,
            typeof params.height === "number" ? params.height : 100
          );
          if (typeof params.fillHex === "string") {
            setSolidFill(emptyComponent, params.fillHex);
          }
          await appendToParentIfProvided(emptyComponent, params.parentId);
          positionNode(emptyComponent, params.x, params.y);
          createdComponents.push(emptyComponent);
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: createdComponents[0].id,
            nodeName: createdComponents[0].name,
            components: createdComponents.map((component) => ({
              id: component.id,
              name: component.name,
              key: component.key
            }))
          }
        };
      }

      case "create_component_set": {
        const params = request.params ?? {};
        const componentIds = request.nodeIds ?? params.nodeIds;
        if (!Array.isArray(componentIds) || componentIds.length === 0) {
          throw new Error("nodeIds (components to combine as variants) are required for create_component_set");
        }
        const variantComponents = await Promise.all(componentIds.map((componentId) => getSceneNodeById(componentId)));
        for (const variantComponent of variantComponents) {
          if (variantComponent.type !== "COMPONENT") {
            throw new Error(`create_component_set needs COMPONENT nodes (got ${variantComponent.type}: ${variantComponent.id})`);
          }
        }
        const componentSet = figma.combineAsVariants(variantComponents, variantComponents[0].parent);
        if (typeof params.name === "string") {
          componentSet.name = params.name;
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: componentSet.id,
            nodeName: componentSet.name,
            variants: componentSet.children.map((variant) => ({ id: variant.id, name: variant.name }))
          }
        };
      }

      case "create_instance": {
        const params = request.params ?? {};
        let sourceComponent = null;
        if (typeof params.componentId === "string") {
          sourceComponent = await figma.getNodeByIdAsync(params.componentId);
        } else if (typeof params.componentKey === "string") {
          sourceComponent = await figma.importComponentByKeyAsync(params.componentKey);
        }
        if (sourceComponent && sourceComponent.type === "COMPONENT_SET") {
          sourceComponent = sourceComponent.defaultVariant;
        }
        if (!sourceComponent || sourceComponent.type !== "COMPONENT") {
          throw new Error("create_instance needs componentId (or componentKey) of a COMPONENT or COMPONENT_SET");
        }
        const instance = sourceComponent.createInstance();
        await appendToParentIfProvided(instance, params.parentId);
        positionNode(instance, params.x, params.y);
        if (typeof params.name === "string") {
          instance.name = params.name;
        }
        if (typeof params.width === "number" || typeof params.height === "number") {
          resizeNodeIfSupported(instance, params.width, params.height);
        }
        if (params.properties && typeof params.properties === "object") {
          instance.setProperties(params.properties);
        }
        if (params.textOverrides && typeof params.textOverrides === "object") {
          for (const [layerName, newCharacters] of Object.entries(params.textOverrides)) {
            const matchingTexts = instance.findAll((child) => child.type === "TEXT" && child.name === layerName);
            if (matchingTexts.length === 0) {
              throw new Error(`create_instance: no text layer named "${layerName}" in ${instance.name}`);
            }
            for (const textNode of matchingTexts) {
              await loadFontsForTextNode(textNode);
              textNode.characters = String(newCharacters);
            }
          }
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: instance.id,
            nodeName: instance.name,
            parentId: instance.parent?.id,
            componentId: sourceComponent.id,
            x: instance.x,
            y: instance.y,
            width: instance.width,
            height: instance.height
          }
        };
      }

      case "create_variables": {
        const params = request.params ?? {};
        if (typeof params.collection !== "string" || params.collection === "") {
          throw new Error("collection (name) is required for create_variables");
        }
        const existingCollections = await figma.variables.getLocalVariableCollectionsAsync();
        const collection =
          existingCollections.find((candidate) => candidate.name === params.collection) ??
          figma.variables.createVariableCollection(params.collection);
        if (Array.isArray(params.modes)) {
          params.modes.forEach((modeName, modeIndex) => {
            if (collection.modes.some((mode) => mode.name === modeName)) {
              return;
            }
            const firstMode = collection.modes[0];
            if (modeIndex === 0 && collection.modes.length === 1 && /^Mode \d+$/.test(firstMode.name)) {
              collection.renameMode(firstMode.modeId, modeName);
            } else {
              try {
                collection.addMode(modeName);
              } catch (addModeError) {
                throw new Error(
                  `create_variables: cannot add mode "${modeName}" (${addModeError instanceof Error ? addModeError.message : String(addModeError)}). The Figma plan of this file may allow only one mode per collection; retry with a single mode.`
                );
              }
            }
          });
        }
        const variablesByName = new Map();
        for (const variableId of collection.variableIds) {
          const existingVariable = await figma.variables.getVariableByIdAsync(variableId);
          if (existingVariable) {
            variablesByName.set(existingVariable.name, existingVariable);
          }
        }
        const processedVariables = [];
        for (const variableSpec of Array.isArray(params.variables) ? params.variables : []) {
          let variable = variablesByName.get(variableSpec.name);
          if (!variable) {
            if (!["COLOR", "FLOAT", "STRING", "BOOLEAN"].includes(variableSpec.type)) {
              throw new Error(`create_variables [${variableSpec.name}]: type must be COLOR, FLOAT, STRING or BOOLEAN`);
            }
            variable = figma.variables.createVariable(variableSpec.name, collection, variableSpec.type);
            variablesByName.set(variableSpec.name, variable);
          }
          if (typeof variableSpec.description === "string") {
            variable.description = variableSpec.description;
          }
          if (Array.isArray(variableSpec.scopes)) {
            variable.scopes = variableSpec.scopes;
          }
          if (typeof variableSpec.aliasOf === "string") {
            const targetVariable = variablesByName.get(variableSpec.aliasOf) ?? (await figma.variables.getVariableByIdAsync(variableSpec.aliasOf));
            if (!targetVariable) {
              throw new Error(`create_variables [${variableSpec.name}]: aliasOf "${variableSpec.aliasOf}" not found`);
            }
            for (const mode of collection.modes) {
              variable.setValueForMode(mode.modeId, figma.variables.createVariableAlias(targetVariable));
            }
          } else if (variableSpec.values && typeof variableSpec.values === "object") {
            for (const [modeName, modeValue] of Object.entries(variableSpec.values)) {
              const targetMode = collection.modes.find((mode) => mode.name === modeName);
              if (!targetMode) {
                throw new Error(`create_variables [${variableSpec.name}]: mode "${modeName}" does not exist`);
              }
              variable.setValueForMode(targetMode.modeId, toVariableValue(variable.resolvedType, modeValue));
            }
          } else if (variableSpec.value !== undefined) {
            for (const mode of collection.modes) {
              variable.setValueForMode(mode.modeId, toVariableValue(variable.resolvedType, variableSpec.value));
            }
          }
          processedVariables.push({ id: variable.id, name: variable.name, type: variable.resolvedType });
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            collectionId: collection.id,
            modes: collection.modes.map((mode) => ({ modeId: mode.modeId, name: mode.name })),
            variables: processedVariables
          }
        };
      }

      case "bind_variables": {
        const params = request.params ?? {};
        const bindings = Array.isArray(params.bindings) ? params.bindings : [];
        if (bindings.length === 0) {
          throw new Error("bindings array is required for bind_variables");
        }
        const allVariables = await loadAllLocalVariables();
        const appliedBindings = [];
        for (const binding of bindings) {
          const targetNode = await getSceneNodeById(binding.nodeId);
          let variable = null;
          if (binding.variable !== null && binding.variable !== undefined) {
            const matchedEntry = allVariables.find(
              (entry) =>
                (entry.variable.id === binding.variable || entry.variable.name === binding.variable) &&
                (typeof binding.collection !== "string" || entry.collection.name === binding.collection)
            );
            if (!matchedEntry) {
              throw new Error(`bind_variables: variable not found: ${binding.variable}`);
            }
            variable = matchedEntry.variable;
          }
          try {
            await bindVariableToNodeField(
              targetNode,
              binding.field,
              variable,
              typeof binding.paintIndex === "number" ? binding.paintIndex : 0
            );
          } catch (bindError) {
            throw new Error(
              `bind_variables [${binding.nodeId}.${binding.field}]: ${bindError instanceof Error ? bindError.message : String(bindError)}`
            );
          }
          appliedBindings.push({ nodeId: binding.nodeId, field: binding.field, variable: variable ? variable.name : null });
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: { count: appliedBindings.length, bindings: appliedBindings }
        };
      }

      case "create_styles": {
        const params = request.params ?? {};
        const styleSpecs = Array.isArray(params.styles) ? params.styles : [];
        if (styleSpecs.length === 0) {
          throw new Error("styles array is required for create_styles");
        }
        const processedStyles = [];
        for (const styleSpec of styleSpecs) {
          const styleKind = String(styleSpec.kind ?? "").toUpperCase();
          if (!localStyleListersByKind[styleKind]) {
            throw new Error(`create_styles [${styleSpec.name}]: kind must be PAINT, TEXT or EFFECT`);
          }
          const sourceNode = typeof styleSpec.fromNodeId === "string" ? await getSceneNodeById(styleSpec.fromNodeId) : null;
          let style = await findLocalStyleByName(styleKind, styleSpec.name);
          if (!style) {
            style = styleKind === "PAINT" ? figma.createPaintStyle() : styleKind === "TEXT" ? figma.createTextStyle() : figma.createEffectStyle();
            style.name = styleSpec.name;
          }
          if (typeof styleSpec.description === "string") {
            style.description = styleSpec.description;
          }
          if (styleKind === "PAINT") {
            if (sourceNode) {
              style.paints = JSON.parse(JSON.stringify(sourceNode.fills));
            } else if (typeof styleSpec.fillHex === "string") {
              style.paints = [
                { type: "SOLID", color: parseHexColor(styleSpec.fillHex), opacity: typeof styleSpec.fillOpacity === "number" ? styleSpec.fillOpacity : 1 }
              ];
            } else if (Array.isArray(styleSpec.paints)) {
              style.paints = styleSpec.paints;
            }
          } else if (styleKind === "TEXT") {
            if (sourceNode && sourceNode.type === "TEXT") {
              if (typeof sourceNode.fontName !== "symbol") {
                await figma.loadFontAsync(sourceNode.fontName);
                style.fontName = sourceNode.fontName;
              }
              if (typeof sourceNode.fontSize === "number") style.fontSize = sourceNode.fontSize;
              if (typeof sourceNode.lineHeight !== "symbol") style.lineHeight = sourceNode.lineHeight;
              if (typeof sourceNode.letterSpacing !== "symbol") style.letterSpacing = sourceNode.letterSpacing;
            }
            if (styleSpec.font) {
              style.fontName = await ensureFont(styleSpec.font.family, styleSpec.font.style, styleSpec.font.variationSettings);
            }
            if (typeof styleSpec.fontSize === "number") style.fontSize = styleSpec.fontSize;
            if (styleSpec.lineHeight !== undefined) style.lineHeight = normalizeLineHeightValue(styleSpec.lineHeight);
            if (styleSpec.letterSpacing !== undefined) style.letterSpacing = normalizeLetterSpacingValue(styleSpec.letterSpacing);
          } else {
            if (sourceNode) {
              style.effects = JSON.parse(JSON.stringify(sourceNode.effects));
            } else if (Array.isArray(styleSpec.effects)) {
              style.effects = styleSpec.effects;
            }
          }
          processedStyles.push({ id: style.id, name: style.name, kind: styleKind });
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: { count: processedStyles.length, styles: processedStyles }
        };
      }

      case "apply_styles": {
        const params = request.params ?? {};
        const applications = Array.isArray(params.applications) ? params.applications : [];
        if (applications.length === 0) {
          throw new Error("applications array is required for apply_styles");
        }
        for (const application of applications) {
          const targetNode = await getSceneNodeById(application.nodeId);
          await applyStyleReferencesToNode(targetNode, application);
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: { count: applications.length }
        };
      }

      case "get_document":
        return {
          type: request.type,
          requestId: request.requestId,
          data: serializeNode(figma.currentPage),
        };
      case "get_selection":
        return {
          type: request.type,
          requestId: request.requestId,
          data: figma.currentPage.selection.map((node) => serializeNode(node)),
        };
      case "get_layout_tree": {
        const rootId = request.nodeIds?.[0];
        if (!rootId) throw new Error("rootId is required");
        return {
          type: request.type,
          requestId: request.requestId,
          data: await getLayoutTree(rootId, Number(request.params?.maxNodes ?? 2000)),
        };
      }
      case "get_node": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for get_node");
        }
        const node = await figma.getNodeByIdAsync(nodeId);
        if (!node || node.type === "DOCUMENT") {
          throw new Error(`Node not found: ${nodeId}`);
        }
        const data = serializeNode(node as SceneNode);
        if (!request.params?.includePrototype) {
          return { type: request.type, requestId: request.requestId, data };
        }
        requirePrototypes("get_node includePrototype");
        return {
          type: request.type,
          requestId: request.requestId,
          data: { ...data, prototype: await scanPrototype(node) },
        };
      }
      case "get_prototype_connections": {
        requirePrototypes(request.type);
        const nodeId = request.nodeIds?.[0];
        const root = nodeId ? await figma.getNodeByIdAsync(nodeId) : figma.currentPage;
        if (!root || root.type === "DOCUMENT") {
          throw new Error(`Node not found: ${nodeId}`);
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: await getPrototypeConnections(root, request.params),
        };
      }
      case "trace_prototype_flow": {
        requirePrototypes(request.type);
        const nodeId = request.nodeIds?.[0];
        if (!nodeId) {
          throw new Error("nodeId is required for trace_prototype_flow");
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: await tracePrototypeFlow(await getSceneNodeById(nodeId), request.params),
        };
      }
      case "set_reactions": {
        requirePrototypes(request.type);
        const nodeId = request.nodeIds?.[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_reactions");
        }
        const reactions = request.params?.reactions;
        if (!Array.isArray(reactions)) {
          throw new Error("reactions (array) is required for set_reactions");
        }
        const node = await getSceneNodeById(nodeId);
        if (!("setReactionsAsync" in node)) {
          throw new Error(`set_reactions: node does not support reactions: ${node.id} (${node.type})`);
        }
        const previousReactions = node.reactions;
        await node.setReactionsAsync(reactions);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            previousReactions,
            reactions: node.reactions
          }
        };
      }
      case "get_styles": {
        if (isFigJam()) {
          // FigJam has a limited style API — paint/text/effect/grid style
          // collections may not be available. Return what we can.
          let paintStyles: PaintStyle[] = [];
          let textStyles: TextStyle[] = [];
          let effectStyles: EffectStyle[] = [];
          try {
            paintStyles = await figma.getLocalPaintStylesAsync();
          } catch {
            // Paint styles may not be available in FigJam
          }
          try {
            textStyles = await figma.getLocalTextStylesAsync();
          } catch {
            // Text styles may not be available in FigJam
          }
          try {
            effectStyles = await figma.getLocalEffectStylesAsync();
          } catch {
            // Effect styles may not be available in FigJam
          }
          return {
            type: request.type,
            requestId: request.requestId,
            data: {
              paints: paintStyles.map((style) => ({
                id: style.id,
                name: style.name,
                paints: style.paints,
              })),
              text: textStyles.map((style) => ({
                id: style.id,
                name: style.name,
                fontSize: style.fontSize,
                fontName: style.fontName,
                textDecoration: style.textDecoration,
                lineHeight: style.lineHeight,
                letterSpacing: style.letterSpacing,
              })),
              effects: effectStyles.map((style) => ({
                id: style.id,
                name: style.name,
                effects: style.effects,
              })),
              grids: [],
            },
          };
        }

        const [paintStyles, textStyles, effectStyles, gridStyles] = await Promise.all([
          figma.getLocalPaintStylesAsync(),
          figma.getLocalTextStylesAsync(),
          figma.getLocalEffectStylesAsync(),
          figma.getLocalGridStylesAsync(),
        ]);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            paints: paintStyles.map((style) => ({
              id: style.id,
              name: style.name,
              paints: style.paints,
            })),
            text: textStyles.map((style) => ({
              id: style.id,
              name: style.name,
              fontSize: style.fontSize,
              fontName: style.fontName,
              textDecoration: style.textDecoration,
              lineHeight: style.lineHeight,
              letterSpacing: style.letterSpacing,
            })),
            effects: effectStyles.map((style) => ({
              id: style.id,
              name: style.name,
              effects: style.effects,
            })),
            grids: gridStyles.map((style) => ({
              id: style.id,
              name: style.name,
              layoutGrids: style.layoutGrids,
            })),
          },
        };
      }
      case "get_metadata": {
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            editorType: figma.editorType,
            fileName: figma.root.name,
            currentPageId: figma.currentPage.id,
            currentPageName: figma.currentPage.name,
            pageCount: figma.root.children.length,
            pages: figma.root.children.map((page) => ({
              id: page.id,
              name: page.name,
            })),
          },
        };
      }
      case "get_design_context": {
        const params = request.params ?? {};
        const maxDepth = typeof params.depth === "number" ? params.depth : 2;
        const includeLinks = params.includeLinks !== false;
        const serializeDesignContext = async (node, currentDepth) => {
          const serializedNode = serializeSingleNode(node);
          if (includeLinks && node.type !== "PAGE" && node.type !== "DOCUMENT") {
            const layoutSettings = describeLayoutSettings(node);
            if (layoutSettings) {
              serializedNode.layout = layoutSettings;
            }
            const designLinks = await describeDesignLinks(node);
            if (Object.keys(designLinks).length > 0) {
              serializedNode.links = designLinks;
            }
          }
          if ("children" in node && Array.isArray(node.children)) {
            const children = node.children;
            serializedNode.childCount = children.length;
            if (currentDepth < maxDepth) {
              serializedNode.children = [];
              for (const child of children) {
                serializedNode.children.push(await serializeDesignContext(child, currentDepth + 1));
              }
            }
          }
          return serializedNode;
        };
        const selection = figma.currentPage.selection;
        let contextRoots;
        if (Array.isArray(request.nodeIds) && request.nodeIds.length > 0) {
          const foundNodes = await Promise.all(request.nodeIds.map((nodeId) => figma.getNodeByIdAsync(nodeId)));
          contextRoots = foundNodes.filter((node) => node !== null && node.type !== "DOCUMENT");
          if (contextRoots.length === 0) {
            throw new Error(`Nodes not found: ${request.nodeIds.join(", ")}`);
          }
        } else {
          contextRoots = selection.length > 0 ? [...selection] : [figma.currentPage];
        }
        const contextNodes = [];
        for (const contextRoot of contextRoots) {
          contextNodes.push(await serializeDesignContext(contextRoot, 0));
        }
        const designContextScreenshot = await captureScreenshotForOption(
          params.screenshot,
          contextRoots[0] && contextRoots[0].type !== "PAGE" ? contextRoots[0].id : null,
          false
        );
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            fileName: figma.root.name,
            currentPage: {
              id: figma.currentPage.id,
              name: figma.currentPage.name
            },
            selectionCount: selection.length,
            context: contextNodes,
            ...(designContextScreenshot ? { screenshot: designContextScreenshot } : {})
          }
        };
      }
      case "get_variable_defs": {
        if (isFigJam()) {
          // FigJam may not support the full variables API.
          try {
            const collections = await figma.variables.getLocalVariableCollectionsAsync();
            const variableData = await Promise.all(
              collections.map(async (collection) => {
                const variables = await Promise.all(
                  collection.variableIds.map((id) => figma.variables.getVariableByIdAsync(id))
                );
                return {
                  id: collection.id,
                  name: collection.name,
                  modes: collection.modes.map((mode) => ({
                    modeId: mode.modeId,
                    name: mode.name,
                  })),
                  variables: variables
                    .filter((v): v is Variable => v !== null)
                    .map((variable) => ({
                      id: variable.id,
                      name: variable.name,
                      resolvedType: variable.resolvedType,
                      valuesByMode: Object.fromEntries(
                        Object.entries(variable.valuesByMode).map(([modeId, value]) => [
                          modeId,
                          serializeVariableValue(value),
                        ])
                      ),
                    })),
                };
              })
            );
            return {
              type: request.type,
              requestId: request.requestId,
              data: {
                collections: variableData,
              },
            };
          } catch {
            return {
              type: request.type,
              requestId: request.requestId,
              data: {
                collections: [],
                note: "Variables are not available in FigJam",
              },
            };
          }
        }

        const collections = await figma.variables.getLocalVariableCollectionsAsync();
        const variableData = await Promise.all(
          collections.map(async (collection) => {
            const variables = await Promise.all(
              collection.variableIds.map((id) => figma.variables.getVariableByIdAsync(id))
            );
            return {
              id: collection.id,
              name: collection.name,
              modes: collection.modes.map((mode) => ({
                modeId: mode.modeId,
                name: mode.name,
              })),
              variables: variables
                .filter((v): v is Variable => v !== null)
                .map((variable) => ({
                  id: variable.id,
                  name: variable.name,
                  resolvedType: variable.resolvedType,
                  valuesByMode: Object.fromEntries(
                    Object.entries(variable.valuesByMode).map(([modeId, value]) => [
                      modeId,
                      serializeVariableValue(value),
                    ])
                  ),
                })),
            };
          })
        );
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            collections: variableData,
          },
        };
      }
      case "get_screenshot": {
        const format =
          request.params?.format === "SVG" ||
          request.params?.format === "PDF" ||
          request.params?.format === "JPG" ||
          request.params?.format === "PNG"
            ? request.params.format
            : "PNG";
        const scale = typeof request.params?.scale === "number" ? request.params.scale : 2;
        const clip = request.params?.clip === true;

        // Determine which node(s) to export
        let targetNodes: SceneNode[];
        if (request.nodeIds && request.nodeIds.length > 0) {
          const nodes = await Promise.all(request.nodeIds.map((id) => figma.getNodeByIdAsync(id)));
          targetNodes = nodes.filter(
            (node): node is SceneNode =>
              node !== null && node.type !== "DOCUMENT" && node.type !== "PAGE"
          );
        } else {
          targetNodes = [...figma.currentPage.selection];
        }

        if (targetNodes.length === 0) {
          throw new Error("No nodes to export. Select nodes or provide nodeIds.");
        }

        const exports = await Promise.all(
          targetNodes.map(async (node) => {
            const commonSettings = clip ? { contentsOnly: true, useAbsoluteBounds: true } : {};
            const settings: ExportSettings =
              format === "SVG"
                ? { format: "SVG", ...commonSettings }
                : format === "PDF"
                  ? { format: "PDF", ...commonSettings }
                  : format === "JPG"
                    ? {
                        format: "JPG",
                        constraint: { type: "SCALE", value: scale },
                        ...commonSettings,
                      }
                    : {
                        format: "PNG",
                        constraint: { type: "SCALE", value: scale },
                        ...commonSettings,
                      };

            const bytes = await node.exportAsync(settings);
            const base64 = figma.base64Encode(bytes);
            return {
              nodeId: node.id,
              nodeName: node.name,
              format,
              base64,
              width: node.width,
              height: node.height,
            };
          })
        );

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            exports,
          },
        };
      }
      case "set_node_visibility": {
        const rawItems = request.params?.items;
        if (!Array.isArray(rawItems) || rawItems.length === 0) {
          throw new Error("items is required for set_node_visibility");
        }
        const items = rawItems as Array<{ nodeId: string; visible: boolean }>;
        const results: Array<
          | { nodeId: string; previousVisible: boolean; visible: boolean }
          | { nodeId: string; error: string }
        > = [];
        for (const { nodeId, visible } of items) {
          const node = await figma.getNodeByIdAsync(nodeId);
          if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
            results.push({ nodeId, error: `Node not found: ${nodeId}` });
            continue;
          }
          const sceneNode = node as SceneNode;
          const previousVisible = sceneNode.visible;
          sceneNode.visible = visible;
          results.push({ nodeId, previousVisible, visible });
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: { results },
        };
      }
      case "set_text_content": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        const text = request.params?.text;
        if (!nodeId) {
          throw new Error("nodeIds is required for set_text_content");
        }
        if (typeof text !== "string") {
          throw new Error("text is required for set_text_content");
        }

        const target = await getTextTargetById(nodeId, "set_text_content");
        await loadFontsForTextNode(target.text);

        const previousCharacters = target.text.characters;
        target.text.characters = text;

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: target.node.id,
            nodeName: target.node.name,
            previousCharacters,
            characters: target.text.characters,
          },
        };
      }
      case "set_text_properties": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_text_properties");
        }

        const target = await getTextTargetById(nodeId, "set_text_properties");
        const text = target.text;
        const params = request.params ?? {};
        const applied: Record<string, unknown> = {};

        await loadFontsForTextNode(text);

        if (typeof params.fontFamily === "string" || typeof params.fontStyle === "string") {
          const currentFontName = typeof text.fontName === "symbol" ? null : text.fontName;
          const nextFamily =
            typeof params.fontFamily === "string" ? params.fontFamily : currentFontName?.family;
          const nextStyle =
            typeof params.fontStyle === "string" ? params.fontStyle : currentFontName?.style;

          if (!nextFamily || !nextStyle) {
            throw new Error(
              "fontFamily and fontStyle must resolve to a concrete font for set_text_properties"
            );
          }

          text.fontName = await ensureFont(nextFamily, nextStyle);
          applied.fontName = text.fontName;
        }

        if (typeof params.fontSize === "number") {
          text.fontSize = params.fontSize;
          applied.fontSize = text.fontSize;
        }

        if (
          params.textAlignHorizontal !== undefined ||
          params.textAlignVertical !== undefined ||
          params.textAutoResize !== undefined
        ) {
          if (target.kind !== "text") {
            throw new Error(
              "textAlignHorizontal/textAlignVertical/textAutoResize are only supported on TEXT nodes — they do not exist on STICKY/SHAPE_WITH_TEXT text"
            );
          }
          const node = target.node;
          if (
            params.textAlignHorizontal === "LEFT" ||
            params.textAlignHorizontal === "CENTER" ||
            params.textAlignHorizontal === "RIGHT" ||
            params.textAlignHorizontal === "JUSTIFIED"
          ) {
            node.textAlignHorizontal = params.textAlignHorizontal;
            applied.textAlignHorizontal = node.textAlignHorizontal;
          }

          if (
            params.textAlignVertical === "TOP" ||
            params.textAlignVertical === "CENTER" ||
            params.textAlignVertical === "BOTTOM"
          ) {
            node.textAlignVertical = params.textAlignVertical;
            applied.textAlignVertical = node.textAlignVertical;
          }

          if (
            params.textAutoResize === "NONE" ||
            params.textAutoResize === "WIDTH_AND_HEIGHT" ||
            params.textAutoResize === "HEIGHT" ||
            params.textAutoResize === "TRUNCATE"
          ) {
            node.textAutoResize = params.textAutoResize;
            applied.textAutoResize = node.textAutoResize;
          }
        }

        if (typeof params.lineHeightPx === "number") {
          text.lineHeight = {
            unit: "PIXELS",
            value: params.lineHeightPx,
          };
          applied.lineHeight = text.lineHeight;
        }

        if (typeof params.letterSpacingPx === "number") {
          text.letterSpacing = {
            unit: "PIXELS",
            value: params.letterSpacingPx,
          };
          applied.letterSpacing = text.letterSpacing;
        }

        if (typeof params.fillHex === "string") {
          const fillOpacity =
            typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
          applyTextFill(text, params.fillHex, fillOpacity);
          applied.fillHex = params.fillHex;
          applied.fillOpacity = fillOpacity ?? 1;
        }

        const node = target.node;
        if (typeof params.x === "number" || typeof params.y === "number") {
          positionNode(node, params.x, params.y);
          applied.x = node.x;
          applied.y = node.y;
        }

        resizeNodeIfSupported(node, params.width, params.height);
        if (typeof params.width === "number" || typeof params.height === "number") {
          applied.width = node.width;
          applied.height = node.height;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied,
          },
        };
      }
      case "set_node_properties": {
        const nodeIds = request.nodeIds;
        if (!nodeIds || nodeIds.length === 0) {
          throw new Error("nodeIds is required for set_node_properties");
        }

        // Transport/meta keys are not node properties.
        const { nodeIds: _batchIds, fileKey: _fileKey, ...params } = request.params ?? {};
        const hasUpdates = Object.keys(params).length > 0;

        if (!hasUpdates) {
          throw new Error("At least one property is required for set_node_properties");
        }

        // Resolve every node before mutating so a missing id cannot leave a
        // partial batch applied.
        const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));

        const applyUpdates = (node: SceneNode): Record<string, unknown> => {
          const applied: Record<string, unknown> = {};

          // Capture the id before the `in` narrowing below: when a property
          // exists on every SceneNode the else-branch narrows to `never`.
          const id = node.id;

          if (typeof params.name === "string") {
            node.name = params.name;
            applied.name = node.name;
          }

          if (typeof params.visible === "boolean") {
            node.visible = params.visible;
            applied.visible = node.visible;
          }

          if (typeof params.x === "number" || typeof params.y === "number") {
            if (!("x" in node) || !("y" in node)) {
              throw new Error(`Node does not support x/y positioning: ${id}`);
            }
            positionNode(node, params.x, params.y);
            applied.x = node.x;
            applied.y = node.y;
          }

          if (typeof params.width === "number" || typeof params.height === "number") {
            resizeNodeIfSupported(node, params.width, params.height);
            applied.width = node.width;
            applied.height = node.height;
          }

          if (typeof params.rotation === "number") {
            if (!("rotation" in node)) {
              throw new Error(`Node does not support rotation: ${id}`);
            }
            node.rotation = params.rotation;
            applied.rotation = node.rotation;
          }

          if (typeof params.opacity === "number") {
            if (!("opacity" in node)) {
              throw new Error(`Node does not support opacity: ${id}`);
            }
            node.opacity = params.opacity;
            applied.opacity = node.opacity;
          }

          if (typeof params.cornerRadius === "number") {
            if (!("cornerRadius" in node)) {
              throw new Error(`Node does not support cornerRadius: ${id}`);
            }
            const cornerNode = node as CornerMixin;
            cornerNode.cornerRadius = params.cornerRadius;
            applied.cornerRadius = cornerNode.cornerRadius;
          }

          return applied;
        };

        if (nodes.length === 1) {
          const node = nodes[0];
          const applied = applyUpdates(node);
          return {
            type: request.type,
            requestId: request.requestId,
            data: {
              nodeId: node.id,
              nodeName: node.name,
              applied,
            },
          };
        }

        const results = nodes.map((node) => ({
          nodeId: node.id,
          nodeName: node.name,
          applied: applyUpdates(node),
        }));
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            updatedCount: results.length,
            results,
          },
        };
      }
      case "set_solid_fill": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_solid_fill");
        }

        const node = await getSceneNodeById(nodeId);
        const params = request.params ?? {};

        if (typeof params.hex !== "string") {
          throw new Error("hex is required");
        }
        const target = params.target === "stroke" ? "stroke" : "fill";
        const opacity = typeof params.opacity === "number" ? params.opacity : undefined;

        setSolidFill(node, params.hex, opacity, target);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied: {
              target,
              hex: params.hex,
              opacity: opacity ?? 1,
            },
          },
        };
      }
      case "set_gradient_fill": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_gradient_fill");
        }

        const node = await getSceneNodeById(nodeId);
        const params = request.params ?? {};

        const target = params.target === "stroke" ? "stroke" : "fill";
        if (target === "fill" && !("fills" in node)) {
          throw new Error(`Node does not support fills: ${node.id}`);
        }
        if (target === "stroke" && !("strokes" in node)) {
          throw new Error(`Node does not support strokes: ${node.id}`);
        }

        const gradientType =
          typeof params.gradientType === "string" ? (params.gradientType as string) : "LINEAR";
        const paintType = `GRADIENT_${gradientType}` as GradientPaintType;
        if (
          paintType !== "GRADIENT_LINEAR" &&
          paintType !== "GRADIENT_RADIAL" &&
          paintType !== "GRADIENT_ANGULAR" &&
          paintType !== "GRADIENT_DIAMOND"
        ) {
          throw new Error(`Unsupported gradient type: ${gradientType}`);
        }

        if (!Array.isArray(params.gradientStops) || params.gradientStops.length < 2) {
          throw new Error("gradientStops must have at least 2 entries");
        }
        const stops = params.gradientStops as GradientStopInput[];

        const transform =
          Array.isArray(params.gradientTransform) && params.gradientTransform.length === 2
            ? (params.gradientTransform as Transform)
            : undefined;

        const opacity = typeof params.opacity === "number" ? params.opacity : undefined;

        const paint = buildGradientPaint(paintType, stops, transform, opacity);

        if (target === "fill") {
          (node as GeometryMixin & { fills: ReadonlyArray<Paint> }).fills = [paint];
        } else {
          (node as GeometryMixin & { strokes: ReadonlyArray<Paint> }).strokes = [paint];
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied: {
              target,
              gradientType: paintType,
              stops: paint.gradientStops.length,
            },
          },
        };
      }
      case "set_3d": {
        const params = request.params ?? {};
        const targetNodeIds = request.nodeIds ?? params.nodeIds ?? [];
        if (!Array.isArray(targetNodeIds) || targetNodeIds.length === 0) {
          throw new Error("nodeIds array is required for set_3d");
        }
        if (!has3dSettings(params)) {
          throw new Error("set_3d needs at least one of transform3d, transformOrigin, scene3d, parentPerspective");
        }
        const resolvedTargets = await Promise.all(targetNodeIds.map((nodeId) => getSceneNodeById(nodeId)));
        const updatedNodes = resolvedTargets.map((targetNode) => ({
          nodeId: targetNode.id,
          nodeName: targetNode.name,
          applied: apply3dSettings(targetNode, params)
        }));
        return {
          type: request.type,
          requestId: request.requestId,
          data: { updatedCount: updatedNodes.length, nodes: updatedNodes }
        };
      }
      case "set_effects": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_effects");
        }

        const node = await getSceneNodeById(nodeId);
        if (!("effects" in node)) {
          throw new Error(`Node does not support effects: ${node.id}`);
        }

        const params = request.params ?? {};
        if (!Array.isArray(params.effects)) {
          throw new Error("effects must be an array (pass [] to clear)");
        }

        const built = (params.effects as Array<Record<string, unknown>>).map((raw, i): Effect => {
          const type = raw.type;
          if (type === "DROP_SHADOW" || type === "INNER_SHADOW") {
            if (typeof raw.color !== "string") {
              throw new Error(`effects[${i}].color must be a hex string`);
            }
            const offset = raw.offset as { x?: unknown; y?: unknown } | undefined;
            if (!offset || typeof offset.x !== "number" || typeof offset.y !== "number") {
              throw new Error(`effects[${i}].offset must be {x,y} numbers`);
            }
            if (typeof raw.radius !== "number") {
              throw new Error(`effects[${i}].radius must be a number`);
            }
            const rgb = parseHexColor(raw.color);
            const alpha = typeof raw.opacity === "number" ? raw.opacity : 1;
            return {
              type,
              color: { r: rgb.r, g: rgb.g, b: rgb.b, a: alpha },
              offset: { x: offset.x, y: offset.y },
              radius: raw.radius,
              spread: typeof raw.spread === "number" ? raw.spread : 0,
              visible: raw.visible === undefined ? true : Boolean(raw.visible),
              blendMode:
                typeof raw.blendMode === "string" ? (raw.blendMode as BlendMode) : "NORMAL",
            };
          }
          if (type === "LAYER_BLUR" || type === "BACKGROUND_BLUR") {
            if (typeof raw.radius !== "number") {
              throw new Error(`effects[${i}].radius must be a number`);
            }
            return {
              type,
              radius: raw.radius,
              visible: raw.visible === undefined ? true : Boolean(raw.visible),
            } as Effect;
          }
          throw new Error(`Unsupported effect type at effects[${i}]: ${String(type)}`);
        });

        (node as BlendMixin & { effects: ReadonlyArray<Effect> }).effects = built;

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied: { count: built.length },
          },
        };
      }
      case "set_stroke_properties": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_stroke_properties");
        }

        const node = await getSceneNodeById(nodeId);
        const params = request.params ?? {};
        const applied: Record<string, unknown> = {};

        if (typeof params.strokeWeight === "number") {
          if (!("strokeWeight" in node)) {
            throw new Error(`Node does not support strokeWeight: ${node.id}`);
          }
          (node as MinimalStrokesMixin).strokeWeight = params.strokeWeight;
          applied.strokeWeight = params.strokeWeight;
        }

        if (
          params.strokeAlign === "INSIDE" ||
          params.strokeAlign === "OUTSIDE" ||
          params.strokeAlign === "CENTER"
        ) {
          if (!("strokeAlign" in node)) {
            throw new Error(`Node does not support strokeAlign: ${node.id}`);
          }
          (node as MinimalStrokesMixin).strokeAlign = params.strokeAlign;
          applied.strokeAlign = params.strokeAlign;
        }

        if (Array.isArray(params.dashPattern)) {
          if (!("dashPattern" in node)) {
            throw new Error(`Node does not support dashPattern: ${node.id}`);
          }
          const pattern = (params.dashPattern as unknown[]).map((n, i) => {
            if (typeof n !== "number" || n < 0) {
              throw new Error(`dashPattern[${i}] must be a non-negative number`);
            }
            return n;
          });
          (node as MinimalStrokesMixin).dashPattern = pattern;
          applied.dashPattern = pattern;
        }

        if (typeof params.strokeCap === "string") {
          if (!("strokeCap" in node)) {
            throw new Error(`Node does not support strokeCap: ${node.id}`);
          }
          (node as SceneNode & { strokeCap: StrokeCap }).strokeCap = params.strokeCap as StrokeCap;
          applied.strokeCap = params.strokeCap;
        }

        if (typeof params.strokeJoin === "string") {
          if (!("strokeJoin" in node)) {
            throw new Error(`Node does not support strokeJoin: ${node.id}`);
          }
          (node as SceneNode & { strokeJoin: StrokeJoin }).strokeJoin =
            params.strokeJoin as StrokeJoin;
          applied.strokeJoin = params.strokeJoin;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied,
          },
        };
      }
      case "set_auto_layout": {
        if (isFigJam()) {
          throw new Error("set_auto_layout is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for set_auto_layout");
        }

        const node = await getSceneNodeById(nodeId);
        if (node.type === "SECTION") {
          throw new Error(`Auto-layout is not supported on sections in Figma's API: ${node.id}`);
        }
        if (!("layoutMode" in node)) {
          throw new Error(`Node does not support auto-layout: ${node.id}`);
        }
        const frame = node as FrameNode;
        const params = request.params ?? {};
        const applied: Record<string, unknown> = {};

        if (
          params.layoutMode === "NONE" ||
          params.layoutMode === "HORIZONTAL" ||
          params.layoutMode === "VERTICAL"
        ) {
          frame.layoutMode = params.layoutMode;
          applied.layoutMode = params.layoutMode;
        }

        if (typeof params.itemSpacing === "number") {
          frame.itemSpacing = params.itemSpacing;
          applied.itemSpacing = params.itemSpacing;
        }
        if (typeof params.counterAxisSpacing === "number") {
          (frame as FrameNode & { counterAxisSpacing: number }).counterAxisSpacing =
            params.counterAxisSpacing;
          applied.counterAxisSpacing = params.counterAxisSpacing;
        }

        if (typeof params.paddingTop === "number") {
          frame.paddingTop = params.paddingTop;
          applied.paddingTop = params.paddingTop;
        }
        if (typeof params.paddingRight === "number") {
          frame.paddingRight = params.paddingRight;
          applied.paddingRight = params.paddingRight;
        }
        if (typeof params.paddingBottom === "number") {
          frame.paddingBottom = params.paddingBottom;
          applied.paddingBottom = params.paddingBottom;
        }
        if (typeof params.paddingLeft === "number") {
          frame.paddingLeft = params.paddingLeft;
          applied.paddingLeft = params.paddingLeft;
        }

        if (
          params.primaryAxisAlignItems === "MIN" ||
          params.primaryAxisAlignItems === "MAX" ||
          params.primaryAxisAlignItems === "CENTER" ||
          params.primaryAxisAlignItems === "SPACE_BETWEEN"
        ) {
          frame.primaryAxisAlignItems = params.primaryAxisAlignItems;
          applied.primaryAxisAlignItems = params.primaryAxisAlignItems;
        }
        if (
          params.counterAxisAlignItems === "MIN" ||
          params.counterAxisAlignItems === "MAX" ||
          params.counterAxisAlignItems === "CENTER" ||
          params.counterAxisAlignItems === "BASELINE"
        ) {
          frame.counterAxisAlignItems = params.counterAxisAlignItems;
          applied.counterAxisAlignItems = params.counterAxisAlignItems;
        }

        if (params.primaryAxisSizingMode === "FIXED" || params.primaryAxisSizingMode === "AUTO") {
          frame.primaryAxisSizingMode = params.primaryAxisSizingMode;
          applied.primaryAxisSizingMode = params.primaryAxisSizingMode;
        }
        if (params.counterAxisSizingMode === "FIXED" || params.counterAxisSizingMode === "AUTO") {
          frame.counterAxisSizingMode = params.counterAxisSizingMode;
          applied.counterAxisSizingMode = params.counterAxisSizingMode;
        }

        if (params.layoutWrap === "NO_WRAP" || params.layoutWrap === "WRAP") {
          (frame as FrameNode & { layoutWrap: "NO_WRAP" | "WRAP" }).layoutWrap = params.layoutWrap;
          applied.layoutWrap = params.layoutWrap;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            applied,
          },
        };
      }
      case "create_page": {
        const params = request.params ?? {};
        const page = figma.createPage();

        if (typeof params.name === "string") {
          page.name = params.name;
        }

        // The document is loaded with `documentAccess: "dynamic-page"`, so the
        // page must be switched with the async setter — assigning
        // `figma.currentPage` directly throws there.
        if (params.setAsCurrent === true) {
          await figma.setCurrentPageAsync(page);
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            pageId: page.id,
            pageName: page.name,
            index: figma.root.children.indexOf(page),
            isCurrentPage: figma.currentPage.id === page.id,
          },
        };
      }
      case "create_frame": {
        const params = request.params ?? {};
        const frame = figma.createFrame();
        if (typeof params.name === "string") {
          frame.name = params.name;
        }
        const width = typeof params.width === "number" ? params.width : 100;
        const height = typeof params.height === "number" ? params.height : 100;
        frame.resize(width, height);
        if (typeof params.fillHex === "string") {
          const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : void 0;
          setSolidFill(frame, params.fillHex, fillOpacity);
        }
        if (typeof params.cornerRadius === "number") {
          frame.cornerRadius = params.cornerRadius;
        }
        if (typeof params.clipsContent === "boolean") {
          frame.clipsContent = params.clipsContent;
        }
        if (params.constraints && typeof params.constraints === "object") {
          frame.constraints = {
            horizontal: params.constraints.horizontal || "MIN",
            vertical: params.constraints.vertical || "MIN"
          };
        }
        if (params.layoutMode === "HORIZONTAL" || params.layoutMode === "VERTICAL") {
          frame.layoutMode = params.layoutMode;
          if (typeof params.itemSpacing === "number") frame.itemSpacing = params.itemSpacing;
          if (typeof params.paddingTop === "number") frame.paddingTop = params.paddingTop;
          if (typeof params.paddingRight === "number") frame.paddingRight = params.paddingRight;
          if (typeof params.paddingBottom === "number") frame.paddingBottom = params.paddingBottom;
          if (typeof params.paddingLeft === "number") frame.paddingLeft = params.paddingLeft;
          if (params.primaryAxisAlignItems) frame.primaryAxisAlignItems = params.primaryAxisAlignItems;
          if (params.counterAxisAlignItems) frame.counterAxisAlignItems = params.counterAxisAlignItems;
          if (params.primaryAxisSizingMode) frame.primaryAxisSizingMode = params.primaryAxisSizingMode;
          if (params.counterAxisSizingMode) frame.counterAxisSizingMode = params.counterAxisSizingMode;
        }
        await appendToParentIfProvided(frame, params.parentId);
        positionNode(frame, params.x, params.y);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: frame.id,
            nodeName: frame.name,
            parentId: frame.parent?.id,
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height
          }
        };
      }
      case "create_section": {
        const params = request.params ?? {};
        const section = figma.createSection();

        if (typeof params.name === "string") {
          section.name = params.name;
        }

        const width = typeof params.width === "number" ? params.width : 100;
        const height = typeof params.height === "number" ? params.height : 100;
        section.resize(Math.max(width, 0.01), Math.max(height, 0.01));

        if (typeof params.fillHex === "string") {
          const fillOpacity =
            typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
          setSolidFill(section, params.fillHex, fillOpacity);
        }

        if (typeof params.sectionContentsHidden === "boolean") {
          section.sectionContentsHidden = params.sectionContentsHidden;
        }

        try {
          await appendToParentIfProvided(section, params.parentId);
        } catch (e) {
          section.remove();
          throw new Error(
            `Failed to append section to parent: ${e instanceof Error ? e.message : String(e)}`
          );
        }
        positionNode(section, params.x, params.y);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: section.id,
            nodeName: section.name,
            parentId: section.parent?.id,
            x: section.x,
            y: section.y,
            width: section.width,
            height: section.height,
          },
        };
      }
      case "create_text": {
        const params = request.params ?? {};
        const text = figma.createText();
        const fontFamily = typeof params.fontFamily === "string" ? params.fontFamily : "Inter";
        const fontStyle = typeof params.fontStyle === "string" ? params.fontStyle : "Regular";
        const variationSettings = params.variationSettings || (typeof params.fontWeight === "number" ? { wght: params.fontWeight } : void 0);
        text.fontName = await ensureFont(fontFamily, fontStyle, variationSettings);
        if (typeof params.name === "string") {
          text.name = params.name;
        }
        if (typeof params.characters === "string") {
          text.characters = params.characters;
        }
        if (typeof params.fontSize === "number") {
          text.fontSize = params.fontSize;
        }
        if (typeof params.fillHex === "string") {
          const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : void 0;
          applyTextFill(text, params.fillHex, fillOpacity);
        }
        if (params.textAlignHorizontal === "LEFT" || params.textAlignHorizontal === "CENTER" || params.textAlignHorizontal === "RIGHT" || params.textAlignHorizontal === "JUSTIFIED") {
          text.textAlignHorizontal = params.textAlignHorizontal;
        }
        if (params.textAutoResize === "NONE" || params.textAutoResize === "WIDTH_AND_HEIGHT" || params.textAutoResize === "HEIGHT" || params.textAutoResize === "TRUNCATE") {
          text.textAutoResize = params.textAutoResize;
        }
        if (typeof params.letterSpacing === "number") {
          text.letterSpacing = { value: params.letterSpacing, unit: params.letterSpacingUnit === "PIXELS" ? "PIXELS" : "PERCENT" };
        } else if (params.letterSpacing && typeof params.letterSpacing === "object" && typeof params.letterSpacing.value === "number") {
          text.letterSpacing = { value: params.letterSpacing.value, unit: params.letterSpacing.unit === "PIXELS" ? "PIXELS" : "PERCENT" };
        }
        if (typeof params.lineHeight === "number") {
          text.lineHeight = { value: params.lineHeight, unit: params.lineHeightUnit === "PIXELS" ? "PIXELS" : "PERCENT" };
        } else if (params.lineHeight && typeof params.lineHeight === "object") {
          if (params.lineHeight.unit === "AUTO") {
            text.lineHeight = { unit: "AUTO" };
          } else if (typeof params.lineHeight.value === "number") {
            text.lineHeight = { value: params.lineHeight.value, unit: params.lineHeight.unit === "PIXELS" ? "PIXELS" : "PERCENT" };
          }
        }
        if (params.constraints && typeof params.constraints === "object") {
          text.constraints = {
            horizontal: params.constraints.horizontal || "MIN",
            vertical: params.constraints.vertical || "MIN"
          };
        }
        if (params.leadingTrim === "CAP_HEIGHT" || params.verticalTrim === "CAP_HEIGHT") {
          text.leadingTrim = "CAP_HEIGHT";
        } else if (params.leadingTrim === "NONE" || params.verticalTrim === "NONE") {
          text.leadingTrim = "NONE";
        }
        if (Array.isArray(params.styledRuns)) {
          for (const run of params.styledRuns) {
            if (!run || typeof run !== "object") continue;
            const start = typeof run.start === "number" ? Math.max(0, run.start) : 0;
            const end = typeof run.end === "number" ? Math.min(text.characters.length, run.end) : text.characters.length;
            if (start >= end) continue;
            if (typeof run.fillHex === "string") {
              text.setRangeFills(start, end, [{
                type: "SOLID",
                color: parseHexColor(run.fillHex),
                opacity: typeof run.fillOpacity === "number" ? run.fillOpacity : 1
              }]);
            }
            if (typeof run.fontSize === "number") {
              text.setRangeFontSize(start, end, run.fontSize);
            }
            if (run.variationSettings || typeof run.fontWeight === "number") {
              const vSettings = run.variationSettings || { wght: run.fontWeight };
              const runFont = {
                family: text.fontName.family,
                style: text.fontName.style,
                variationSettings: vSettings
              };
              text.setRangeFontName(start, end, runFont);
            }
          }
        }
        resizeNodeIfSupported(text, params.width, params.height);
        await appendToParentIfProvided(text, params.parentId);
        positionNode(text, params.x, params.y);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: text.id,
            nodeName: text.name,
            parentId: text.parent?.id,
            characters: text.characters,
            x: text.x,
            y: text.y,
            width: text.width,
            height: text.height
          }
        };
      }
      case "create_shape": {
        const params = request.params ?? {};
        const shapeType = params.shapeType;
        let node: SceneNode;

        if (shapeType === "ELLIPSE") {
          node = figma.createEllipse();
        } else if (shapeType === "LINE") {
          node = figma.createLine();
        } else {
          node = figma.createRectangle();
        }

        if (typeof params.name === "string") {
          node.name = params.name;
        }

        resizeNodeIfSupported(node, params.width, params.height);

        if (typeof params.rotation === "number" && "rotation" in node) {
          node.rotation = params.rotation;
        }

        if (shapeType === "LINE" && typeof params.fillHex === "string") {
          throw new Error("LINE shapes do not support fillHex — use strokeHex instead");
        }

        if (typeof params.fillHex === "string") {
          const fillOpacity =
            typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
          setSolidFill(node, params.fillHex, fillOpacity);
        }

        if (shapeType === "LINE" && typeof params.strokeHex !== "string") {
          throw new Error(
            "LINE shapes require strokeHex (lines have no fill, so without a stroke they are invisible)"
          );
        }

        if (typeof params.strokeHex === "string") {
          // Captured before the guard: every shape created above has `strokes`,
          // so TypeScript narrows `node` to `never` inside it.
          const shapeId = node.id;
          if (!("strokes" in node)) {
            throw new Error(`Node does not support strokes: ${shapeId}`);
          }
          const strokeOpacity =
            typeof params.strokeOpacity === "number" ? params.strokeOpacity : undefined;
          setSolidFill(node, params.strokeHex, strokeOpacity, "stroke");
        }

        if ("strokeWeight" in node && typeof params.strokeWeight === "number") {
          node.strokeWeight = params.strokeWeight;
        }

        if (typeof params.cornerRadius === "number" && "cornerRadius" in node) {
          node.cornerRadius = params.cornerRadius;
        }

        await appendToParentIfProvided(node, params.parentId);
        positionNode(node, params.x, params.y);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            shapeType,
            parentId: node.parent?.id,
            x: "x" in node ? node.x : undefined,
            y: "y" in node ? node.y : undefined,
            width: "width" in node ? node.width : undefined,
            height: "height" in node ? node.height : undefined,
          },
        };
      }
      case "create_image": {
        const params = request.params ?? {};
        if (typeof params.imageBase64 !== "string" || params.imageBase64.length === 0) {
          throw new Error("imageBase64 is required for create_image");
        }

        const image = figma.createImage(decodeBase64ToBytes(params.imageBase64));
        const imageSize = await image.getSizeAsync();
        const node = figma.createRectangle();

        if (typeof params.name === "string") {
          node.name = params.name;
        }

        const aspectRatio = imageSize.width / imageSize.height;
        const width =
          typeof params.width === "number"
            ? params.width
            : typeof params.height === "number"
              ? params.height * aspectRatio
              : imageSize.width;
        const height =
          typeof params.height === "number"
            ? params.height
            : typeof params.width === "number"
              ? params.width / aspectRatio
              : imageSize.height;

        node.resize(width, height);
        node.fills = [
          {
            type: "IMAGE",
            imageHash: image.hash,
            scaleMode: params.scaleMode === "FIT" ? "FIT" : "FILL",
          },
        ];

        if (typeof params.cornerRadius === "number") {
          node.cornerRadius = params.cornerRadius;
        }

        await appendToParentIfProvided(node, params.parentId);
        positionNode(node, params.x, params.y);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            parentId: node.parent?.id,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
            imageHash: image.hash,
          },
        };
      }
      case "create_svg": {
        const params = request.params ?? {};
        if (typeof params.svgText !== "string" || params.svgText.trim().length === 0) {
          throw new Error("svgText is required for create_svg");
        }

        // Validate the destination before creating anything. createNodeFromSvg
        // immediately inserts a node on the current page, so resolving the
        // parent afterwards could leave an orphan behind when parentId is bad.
        const parent =
          typeof params.parentId === "string"
            ? await getParentNodeById(params.parentId)
            : undefined;

        const node = figma.createNodeFromSvg(params.svgText);
        try {
          if (typeof params.name === "string") {
            node.name = params.name;
          }

          resizeNodeIfSupported(node, params.width, params.height);
          parent?.appendChild(node);
          positionNode(node, params.x, params.y);
        } catch (error) {
          node.remove();
          throw error;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            nodeType: node.type,
            parentId: node.parent?.id,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
            childCount: node.children.length,
          },
        };
      }
      case "create_sticky": {
        requireFigJamApi("create_sticky", "createSticky", figma.createSticky);

        const sticky = figma.createSticky();
        const params = request.params ?? {};

        if (typeof params.name === "string") {
          sticky.name = params.name;
        }
        if (typeof params.characters === "string") {
          try {
            const currentFont = sticky.text.fontName;
            if (typeof currentFont !== "symbol") {
              await figma.loadFontAsync(currentFont);
            }
            sticky.text.characters = params.characters;
          } catch (e) {
            sticky.remove();
            throw new Error(
              `Failed to set sticky text: ${e instanceof Error ? e.message : String(e)}`
            );
          }
        }

        if (typeof params.isWideWidth === "boolean") {
          sticky.isWideWidth = params.isWideWidth;
        }

        try {
          await appendToParentIfProvided(sticky, params.parentId);
        } catch (e) {
          sticky.remove();
          throw new Error(
            `Failed to append sticky to parent: ${e instanceof Error ? e.message : String(e)}`
          );
        }
        positionNode(sticky, params.x, params.y);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: sticky.id,
            nodeName: sticky.name,
            parentId: sticky.parent?.id,
            x: sticky.x,
            y: sticky.y,
            width: sticky.width,
            height: sticky.height,
          },
        };
      }
      case "create_shape_with_text": {
        requireFigJamApi(
          "create_shape_with_text",
          "createShapeWithText",
          figma.createShapeWithText
        );

        const params = request.params ?? {};
        const shape = figma.createShapeWithText();

        if (typeof params.name === "string") {
          shape.name = params.name;
        }

        if (typeof params.shapeType === "string") {
          shape.shapeType = params.shapeType as ShapeWithTextNode["shapeType"];
        }

        resizeNodeIfSupported(shape, params.width, params.height);

        if (typeof params.rotation === "number") {
          shape.rotation = params.rotation;
        }

        if (typeof params.fillHex === "string") {
          const fillOpacity =
            typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
          setSolidFill(shape, params.fillHex, fillOpacity);
        }

        if (typeof params.strokeHex === "string") {
          const strokeOpacity =
            typeof params.strokeOpacity === "number" ? params.strokeOpacity : undefined;
          setSolidFill(shape, params.strokeHex, strokeOpacity, "stroke");
        }
        if (typeof params.strokeWeight === "number") {
          shape.strokeWeight = params.strokeWeight;
        }

        if (typeof params.textFillHex === "string") {
          const textFillOpacity =
            typeof params.textFillOpacity === "number" ? params.textFillOpacity : undefined;
          applyTextFill(shape.text, params.textFillHex, textFillOpacity);
        }

        if (typeof params.characters === "string") {
          try {
            // The sublayer's current font must be loaded before any text edit.
            const currentFont = shape.text.fontName;
            if (typeof currentFont !== "symbol") {
              await figma.loadFontAsync(currentFont);
            }
            if (typeof params.fontFamily === "string" || typeof params.fontStyle === "string") {
              shape.text.fontName = await ensureFont(
                typeof params.fontFamily === "string" ? params.fontFamily : "Inter",
                typeof params.fontStyle === "string" ? params.fontStyle : "Regular"
              );
            }
            shape.text.characters = params.characters;
            if (typeof params.fontSize === "number") {
              shape.text.fontSize = params.fontSize;
            }
          } catch (e) {
            shape.remove();
            throw new Error(
              `Failed to set shape text: ${e instanceof Error ? e.message : String(e)}`
            );
          }
        }

        try {
          await appendToParentIfProvided(shape, params.parentId);
        } catch (e) {
          shape.remove();
          throw new Error(
            `Failed to append shape to parent: ${e instanceof Error ? e.message : String(e)}`
          );
        }
        positionNode(shape, params.x, params.y);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: shape.id,
            nodeName: shape.name,
            parentId: shape.parent?.id,
            shapeType: shape.shapeType,
            characters: shape.text.characters,
            x: shape.x,
            y: shape.y,
            width: shape.width,
            height: shape.height,
          },
        };
      }
      case "create_connector": {
        requireFigJamApi("create_connector", "createConnector", figma.createConnector);

        const connector = figma.createConnector();
        const params = request.params ?? {};

        if (typeof params.name === "string") {
          connector.name = params.name;
        }

        try {
          // Schema-level refines already require anchors to come with their
          // nodeId; this guard protects direct requests that skip them.
          const anchorMagnet = (
            anchor: unknown
          ): "NONE" | "AUTO" | "TOP" | "LEFT" | "BOTTOM" | "RIGHT" | "CENTER" => {
            if (anchor === "top") return "TOP";
            if (anchor === "bottom") return "BOTTOM";
            if (anchor === "left") return "LEFT";
            if (anchor === "right") return "RIGHT";
            return "AUTO";
          };

          // Set start endpoint
          if (typeof params.startNodeId === "string") {
            connector.connectorStart = {
              endpointNodeId: params.startNodeId,
              magnet: anchorMagnet(params.startAnchor),
            };
          } else if (params.startAnchor !== undefined) {
            throw new Error("startAnchor requires startNodeId");
          } else if (typeof params.startX === "number" && typeof params.startY === "number") {
            connector.connectorStart = {
              position: { x: params.startX, y: params.startY },
            };
          }

          // Set end endpoint
          if (typeof params.endNodeId === "string") {
            connector.connectorEnd = {
              endpointNodeId: params.endNodeId,
              magnet: anchorMagnet(params.endAnchor),
            };
          } else if (params.endAnchor !== undefined) {
            throw new Error("endAnchor requires endNodeId");
          } else if (typeof params.endX === "number" && typeof params.endY === "number") {
            connector.connectorEnd = {
              position: { x: params.endX, y: params.endY },
            };
          }

          // Set connector style
          if (typeof params.strokeWeight === "number") {
            connector.strokeWeight = params.strokeWeight;
          }
          if (typeof params.strokeHex === "string") {
            setSolidFill(connector, params.strokeHex, undefined, "stroke");
          }

          await appendToParentIfProvided(connector, params.parentId);
        } catch (e) {
          connector.remove();
          throw new Error(
            `Failed to create connector: ${e instanceof Error ? e.message : String(e)}`
          );
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: connector.id,
            nodeName: connector.name,
            parentId: connector.parent?.id,
          },
        };
      }
      case "import_html_layers": {
        const params = request.params ?? {};
        const root = params.layers as
          { type?: unknown; width?: unknown; height?: unknown } | undefined;
        if (!root || typeof root !== "object" || typeof root.type !== "string") {
          throw new Error(
            "layers (an html-figma LayerNode tree) is required for import_html_layers"
          );
        }

        const wrapper = figma.createFrame();
        wrapper.name =
          typeof params.name === "string" && params.name.length > 0
            ? params.name
            : "imported layers";
        const rootWidth = typeof root.width === "number" ? root.width : 100;
        const rootHeight = typeof root.height === "number" ? root.height : 100;
        wrapper.resize(Math.max(rootWidth, 1), Math.max(rootHeight, 1));
        wrapper.fills = [];
        wrapper.clipsContent = true;
        // Same contract as the create_* tools: when parentId is given the
        // wrapper is appended into it and x/y are relative to that parent.
        await appendToParentIfProvided(wrapper, params.parentId);
        positionNode(wrapper, params.x, params.y);

        // html-figma catches per-layer render errors internally and keeps
        // going, so a failed layer would otherwise be silent. Count the tree
        // up front and compare with how many layers actually rendered.
        const countLayers = (layer: unknown): number => {
          if (!layer || typeof layer !== "object") return 0;
          const children = (layer as { children?: unknown }).children;
          let total = 1;
          if (Array.isArray(children)) {
            for (const child of children) total += countLayers(child);
          }
          return total;
        };
        const expectedLayerCount = countLayers(root);

        let layerCount = 0;
        // html-figma renderer: walks the tree, creates frames/text/rects/SVG
        // vectors, matches installed fonts (including weights carried by the
        // serialization), and resolves image fills.
        await addLayersToFrame([root as never], wrapper, () => {
          layerCount += 1;
        });

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: wrapper.id,
            nodeName: wrapper.name,
            parentId: wrapper.parent?.id,
            x: wrapper.x,
            y: wrapper.y,
            width: wrapper.width,
            height: wrapper.height,
            layerCount,
            expectedLayerCount,
            ...(layerCount < expectedLayerCount
              ? {
                  warning: `Partial import: ${expectedLayerCount - layerCount} of ${expectedLayerCount} layers failed to render (see the plugin console for per-layer errors). Delete node ${wrapper.id} and retry if completeness matters.`,
                }
              : {}),
          },
        };
      }
      case "duplicate_nodes": {
        if (!request.nodeIds || request.nodeIds.length === 0) {
          throw new Error("nodeIds is required for duplicate_nodes");
        }

        const duplicates = [];
        for (const nodeId of request.nodeIds) {
          const node = await getSceneNodeById(nodeId);
          if (!("clone" in node) || typeof node.clone !== "function") {
            throw new Error(`Node does not support duplication: ${node.id}`);
          }
          const clone = node.clone();
          duplicates.push({
            sourceNodeId: node.id,
            nodeId: clone.id,
            nodeName: clone.name,
            parentId: clone.parent?.id,
          });
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            duplicatedCount: duplicates.length,
            duplicates,
          },
        };
      }
      case "duplicate_with_offset": {
        const nodeIds = request.nodeIds;
        if (!nodeIds || nodeIds.length === 0) {
          throw new Error("nodeIds is required for duplicate_with_offset");
        }
        const offsetX = request.params?.offsetX;
        const offsetY = request.params?.offsetY;
        if (typeof offsetX !== "number" || typeof offsetY !== "number") {
          throw new Error("offsetX and offsetY are required for duplicate_with_offset");
        }

        const duplicates = [];
        for (const nodeId of nodeIds) {
          const node = await getSceneNodeById(nodeId);
          if (!("clone" in node) || typeof node.clone !== "function") {
            throw new Error(`Node does not support duplication: ${node.id}`);
          }
          const clone = node.clone();
          if ("x" in clone && "y" in clone) {
            clone.x = clone.x + offsetX;
            clone.y = clone.y + offsetY;
          }
          duplicates.push({
            sourceNodeId: node.id,
            nodeId: clone.id,
            nodeName: clone.name,
            parentId: clone.parent?.id,
            x: "x" in clone ? clone.x : undefined,
            y: "y" in clone ? clone.y : undefined,
          });
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            duplicatedCount: duplicates.length,
            duplicates,
          },
        };
      }
      case "fit_to_content": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for fit_to_content");
        }

        const node = await getSceneNodeById(nodeId);
        if (node.type !== "SECTION") {
          throw new Error(
            `fit_to_content only supports SECTION nodes (got ${node.type}: ${nodeId})`
          );
        }

        const paddingParam = request.params?.padding;
        const padding = typeof paddingParam === "number" ? paddingParam : 0;
        if (!(padding >= 0)) {
          throw new Error("padding must be >= 0 for fit_to_content");
        }

        const children = node.children;
        if (children.length > 0) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const child of children) {
            minX = Math.min(minX, child.x);
            minY = Math.min(minY, child.y);
            maxX = Math.max(maxX, child.x + child.width);
            maxY = Math.max(maxY, child.y + child.height);
          }
          const shiftX = padding - minX;
          const shiftY = padding - minY;
          if (shiftX !== 0 || shiftY !== 0) {
            for (const child of children) {
              child.x = child.x + shiftX;
              child.y = child.y + shiftY;
            }
          }
          const width = maxX - minX + padding * 2;
          const height = maxY - minY + padding * 2;
          node.resizeWithoutConstraints(Math.max(width, 0.01), Math.max(height, 0.01));
        } else {
          const size = Math.max(padding * 2, 0.01);
          node.resizeWithoutConstraints(size, size);
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            nodeName: node.name,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
            childCount: children.length,
          },
        };
      }
      case "distribute_horizontally":
      case "distribute_vertically": {
        const horizontal = request.type === "distribute_horizontally";
        const nodeIds = request.nodeIds;
        if (!nodeIds || nodeIds.length < 3) {
          throw new Error(`${request.type} requires at least 3 nodeIds`);
        }

        const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
        const pos = (n: SceneNode): number => (horizontal ? n.x : n.y);
        const size = (n: SceneNode): number => (horizontal ? n.width : n.height);
        const setPos = (n: SceneNode, value: number): void => {
          if (horizontal) n.x = value;
          else n.y = value;
        };

        const sorted = [...nodes].sort((a, b) => pos(a) - pos(b));
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        const span = pos(last) + size(last) - pos(first);
        const totalSize = sorted.reduce((sum, n) => sum + size(n), 0);
        const gap = (span - totalSize) / (sorted.length - 1);

        // First and last stay put; everything in between is repositioned so the
        // gaps between consecutive edges are equal.
        let cursor = pos(first) + size(first);
        const results = [];
        for (let i = 1; i < sorted.length; i++) {
          const node = sorted[i];
          const next = cursor + gap;
          setPos(node, next);
          results.push({ nodeId: node.id, [horizontal ? "x" : "y"]: next });
          cursor = next + size(node);
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            axis: horizontal ? "horizontal" : "vertical",
            gap,
            movedCount: results.length,
            results,
          },
        };
      }
      case "align_to_grid": {
        const nodeIds = request.nodeIds;
        if (!nodeIds || nodeIds.length === 0) {
          throw new Error("nodeIds is required for align_to_grid");
        }
        const gridSize = request.params?.gridSize;
        if (typeof gridSize !== "number" || !(gridSize > 0)) {
          throw new Error("gridSize must be a positive number for align_to_grid");
        }

        const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
        const results = nodes.map((node) => {
          node.x = Math.round(node.x / gridSize) * gridSize;
          node.y = Math.round(node.y / gridSize) * gridSize;
          return { nodeId: node.id, x: node.x, y: node.y };
        });

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            gridSize,
            updatedCount: results.length,
            results,
          },
        };
      }
      case "place_below":
      case "place_right_of": {
        const below = request.type === "place_below";
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error(`nodeIds is required for ${request.type}`);
        }
        const params = request.params ?? {};
        const relativeToId = params.relativeToId;
        if (typeof relativeToId !== "string") {
          throw new Error(`relativeToId is required for ${request.type}`);
        }
        const gap = typeof params.gap === "number" ? params.gap : 0;
        const align = params.align === "center" ? "center" : "start";

        const target = await getSceneNodeById(nodeId);
        const relativeTo = await getSceneNodeById(relativeToId);

        if (below) {
          target.y = relativeTo.y + relativeTo.height + gap;
          target.x =
            align === "center"
              ? relativeTo.x + (relativeTo.width - target.width) / 2
              : relativeTo.x;
        } else {
          target.x = relativeTo.x + relativeTo.width + gap;
          target.y =
            align === "center"
              ? relativeTo.y + (relativeTo.height - target.height) / 2
              : relativeTo.y;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: target.id,
            nodeName: target.name,
            x: target.x,
            y: target.y,
          },
        };
      }
      case "reparent_nodes": {
        if (!request.nodeIds || request.nodeIds.length === 0) {
          throw new Error("nodeIds is required for reparent_nodes");
        }
        const parentId = request.params?.parentId;
        if (typeof parentId !== "string") {
          throw new Error("parentId is required for reparent_nodes");
        }

        const parent = await getParentNodeById(parentId);
        const moved = [];

        for (const nodeId of request.nodeIds) {
          const node = await getSceneNodeById(nodeId);
          parent.appendChild(node);
          moved.push({
            nodeId: node.id,
            nodeName: node.name,
            parentId: node.parent?.id,
          });
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            movedCount: moved.length,
            moved,
          },
        };
      }
      case "group_nodes": {
        if (!request.nodeIds || request.nodeIds.length === 0) {
          throw new Error("nodeIds is required for group_nodes");
        }

        const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));

        const explicitParentId = request.params?.parentId;
        let parent: BaseNode & ChildrenMixin;
        if (typeof explicitParentId === "string") {
          parent = await getParentNodeById(explicitParentId);
        } else {
          const parents = new Set(nodes.map((n) => n.parent?.id));
          if (parents.size !== 1 || parents.has(undefined)) {
            throw new Error(
              "group_nodes requires all nodes to share a parent, or pass parentId explicitly"
            );
          }
          const sharedParent = nodes[0].parent;
          if (!sharedParent || !supportsChildren(sharedParent)) {
            throw new Error("Shared parent does not support children");
          }
          parent = sharedParent;
        }

        const group = figma.group(nodes, parent);
        const name = request.params?.name;
        if (typeof name === "string") {
          group.name = name;
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: group.id,
            nodeName: group.name,
            parentId: group.parent?.id,
            childIds: group.children.map((c) => c.id),
          },
        };
      }
      case "ungroup_node": {
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) {
          throw new Error("nodeIds is required for ungroup_node");
        }

        const node = await getSceneNodeById(nodeId);
        if (node.type !== "GROUP" && node.type !== "FRAME") {
          throw new Error(`ungroup_node only works on GROUP or FRAME nodes, got ${node.type}`);
        }

        const parentId = node.parent?.id;
        const orphans = figma.ungroup(node as GroupNode | FrameNode);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            parentId,
            orphanIds: orphans.map((o) => o.id),
          },
        };
      }
      case "set_selection": {
        const ids = request.nodeIds ?? [];
        const nodes: SceneNode[] = [];
        for (const id of ids) {
          nodes.push(await getSceneNodeById(id));
        }
        figma.currentPage.selection = nodes;

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            selectedCount: nodes.length,
            selectedIds: nodes.map((n) => n.id),
          },
        };
      }
      case "scroll_and_zoom_into_view": {
        if (!request.nodeIds || request.nodeIds.length === 0) {
          throw new Error("nodeIds is required for scroll_and_zoom_into_view");
        }

        const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
        figma.viewport.scrollAndZoomIntoView(nodes);

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            framedCount: nodes.length,
            framedIds: nodes.map((n) => n.id),
          },
        };
      }
      case "delete_nodes": {
        if (request.params?.confirm !== true) {
          throw new Error("delete_nodes requires confirm: true");
        }
        if (!request.nodeIds || request.nodeIds.length === 0) {
          throw new Error("nodeIds is required for delete_nodes");
        }

        const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
        const deletions = nodes.map((node) => ({
          nodeId: node.id,
          nodeName: node.name,
          parentId: node.parent?.id,
        }));

        for (const node of nodes) {
          node.remove();
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            deletedCount: deletions.length,
            deletions,
          },
        };
      }
      
      case "patch_nodes": {
        const params = request.params ?? {};
        const nodeIds = request.nodeIds ?? params.nodeIds ?? [];
        if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
          throw new Error("nodeIds array is required for patch_nodes");
        }
        const props = params.properties ?? {};
        const patchedNodes = [];

        const resolvedNodes = await Promise.all(nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
        for (const node of resolvedNodes) {
          
          // Text properties
          if (node.type === "TEXT") {
            if (props.font || props.fontSize !== void 0) {
              let currentFont = node.fontName;
              if (currentFont === figma.mixed) {
                currentFont = { family: "TT Hoves Pro Variable", style: "Regular" };
              }
              const fam = props.font?.family ?? currentFont.family;
              const sty = props.font?.style ?? currentFont.style;
              const vars = props.font?.variationSettings ?? currentFont.variationSettings;
              const safeFont = await ensureFont(fam, sty, vars);
              if (vars) {
                await figma.loadFontAsync(safeFont);
              }
              node.fontName = safeFont;
            }
            if (typeof props.fontSize === "number") {
              node.fontSize = props.fontSize;
            }
            if (props.lineHeight !== void 0) {
              if (props.lineHeight === "AUTO" || (typeof props.lineHeight === "object" && props.lineHeight.unit === "AUTO")) {
                node.lineHeight = { unit: "AUTO" };
              } else if (typeof props.lineHeight === "number") {
                node.lineHeight = { unit: "PIXELS", value: props.lineHeight };
              } else if (typeof props.lineHeight === "object") {
                node.lineHeight = props.lineHeight;
              }
            }
            if (props.letterSpacing !== void 0) {
              if (typeof props.letterSpacing === "number") {
                node.letterSpacing = { unit: "PERCENT", value: props.letterSpacing };
              } else if (typeof props.letterSpacing === "object") {
                node.letterSpacing = props.letterSpacing;
              }
            }
            if (typeof props.leadingTrim === "string" && "leadingTrim" in node) {
              node.leadingTrim = props.leadingTrim;
            }
            if (typeof props.textAlignHorizontal === "string") {
              node.textAlignHorizontal = props.textAlignHorizontal;
            }
            if (typeof props.textAlignVertical === "string") {
              node.textAlignVertical = props.textAlignVertical;
            }
            if (typeof props.textAutoResize === "string") {
              node.textAutoResize = props.textAutoResize;
            }
          }

          // Common styling
          if (props.fills !== void 0 && "fills" in node) {
            if (typeof props.fills === "string") {
              node.fills = [{ type: "SOLID", color: parseHexColor(props.fills), opacity: props.fillOpacity ?? 1 }];
            } else if (Array.isArray(props.fills)) {
              node.fills = props.fills;
            }
          }
          if (props.strokes !== void 0 && "strokes" in node) {
            if (typeof props.strokes === "string") {
              node.strokes = [{ type: "SOLID", color: parseHexColor(props.strokes) }];
            } else if (Array.isArray(props.strokes)) {
              node.strokes = props.strokes;
            }
          }
          if (typeof props.strokeWeight === "number" && "strokeWeight" in node) {
            node.strokeWeight = props.strokeWeight;
          }
          if (typeof props.strokeAlign === "string" && "strokeAlign" in node) {
            node.strokeAlign = props.strokeAlign;
          }
          if (typeof props.opacity === "number") {
            node.opacity = props.opacity;
          }
          if (typeof props.visible === "boolean") {
            node.visible = props.visible;
          }
          if (typeof props.cornerRadius === "number" && "cornerRadius" in node) {
            node.cornerRadius = props.cornerRadius;
          }

          // Auto-centering inside parent
          if (props.centerInParent === true && node.parent && "width" in node.parent && "height" in node.parent) {
            node.x = Math.round((node.parent.width - node.width) / 2);
            node.y = Math.round((node.parent.height - node.height) / 2);
          }

          patchedNodes.push(node);
        }

        let thumbnail = null;
        if (params.thumbnailNodeId) {
          thumbnail = await getNodeThumbnail(params.thumbnailNodeId, params.thumbnailScale);
        } else if (params.returnThumbnail && nodeIds.length > 0) {
          thumbnail = await getNodeThumbnail(nodeIds[0], params.thumbnailScale);
        }

        if (params.highlight !== false && patchedNodes.length > 0) {
          await highlightNodesOnCanvas(patchedNodes);
        }

        const patchScreenshot = await captureScreenshotForOption(params.returnScreenshot, nodeIds[0], true);
        const snapshotMode = params.returnSnapshot;
        const snapshot = snapshotMode === false
          ? null
          : patchedNodes.map((patchedNode) => {
            if (snapshotMode === true || snapshotMode === "full") {
              return getNodeSnapshot(patchedNode);
            }
            return getCompactSnapshot(patchedNode);
          });

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            success: true,
            patchedCount: patchedNodes.length,
            snapshot,
            thumbnail,
            ...(patchScreenshot ? { screenshot: patchScreenshot } : {})
          }
        };
      }

      case "run_script": {
        const code = request.params?.code;
        if (typeof code !== "string" || code.trim() === "") {
          throw new Error("code is required for run_script");
        }
        // Cheap guard against accidental deletions; not a security boundary.
        if (/\.remove\s*(?:\?\.)?\s*\(/.test(code) && request.params?.allowRemove !== true) {
          throw new Error("run_script: code calls .remove(); pass allowRemove: true to confirm");
        }
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const result = await new AsyncFunction("figma", code)(figma);
        let serialized: string | undefined;
        try {
          // Symbols such as figma.mixed would otherwise be dropped or turned into null silently.
          serialized = JSON.stringify(result, (_key, value: unknown) => {
            if (typeof value === "symbol") {
              throw new TypeError("symbol");
            }
            return value;
          });
        } catch {
          throw new Error("run_script: return value must be JSON-serializable");
        }
        let computedSnapshot = null;
        const toHighlightIds = request.params?.highlightNodeIds || request.params?.snapshotNodeIds;
        if (Array.isArray(toHighlightIds) && toHighlightIds.length > 0) {
          const hNodes = await Promise.all(toHighlightIds.map(id => getSceneNodeById(id).catch(() => null)));
          const validHNodes = hNodes.filter(Boolean);
          await highlightNodesOnCanvas(validHNodes);
        }
        if (Array.isArray(request.params?.snapshotNodeIds)) {
          const snapNodes = await Promise.all(request.params.snapshotNodeIds.map(id => getSceneNodeById(id).catch(() => null)));
          computedSnapshot = snapNodes.filter(Boolean).map(getNodeSnapshot);
        }

        let thumbnail = null;
        if (request.params?.thumbnailNodeId) {
          thumbnail = await getNodeThumbnail(request.params.thumbnailNodeId, request.params.thumbnailScale);
        }

        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            result: serialized === undefined ? null : JSON.parse(serialized),
            computedSnapshot,
            thumbnail,
          },
        };
      }
      case "get_motion_styles": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const motion = figma.motion;
        if (!motion || typeof motion.figmaAnimationStyles !== "function") {
          throw new Error(
            "figma.motion.figmaAnimationStyles is not available in this Figma version"
          );
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            styles: motion.figmaAnimationStyles(),
          },
        };
      }
      case "get_node_motion": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for get_node_motion");
        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support animations: ${nodeId}`);
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            animationStyles: node.animationStyles,
            animations: node.animations,
            manualKeyframeTracks: node.manualKeyframeTracks,
            timelines: node.timelines,
          },
        };
      }
      case "apply_animation_style": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for apply_animation_style");
        const styleId = request.params?.styleId;
        if (typeof styleId !== "string")
          throw new Error("styleId is required for apply_animation_style");
        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support applyAnimationStyle: ${nodeId}`);
        }
        const animationStyleData = request.params?.animationStyleData as
          AnimationStyleConfiguration | undefined;
        node.applyAnimationStyle(styleId, animationStyleData);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            animationStyles: node.animationStyles,
          },
        };
      }
      case "remove_animation_style": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for remove_animation_style");
        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support removeAnimationStyle: ${nodeId}`);
        }
        const animationStyleId = request.params?.animationStyleId;
        if (typeof animationStyleId === "string") {
          node.removeAnimationStyle(animationStyleId);
        } else {
          const appliedStyles = node.animationStyles || [];
          for (const style of appliedStyles) {
            node.removeAnimationStyle(style.id);
          }
        }
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            animationStyles: node.animationStyles,
          },
        };
      }

      case "apply_manual_keyframe_track": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for apply_manual_keyframe_track");
        const field = request.params?.field;
        const track = request.params?.track;
        if (!field || !track)
          throw new Error("field and track are required for apply_manual_keyframe_track");

        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support applyManualKeyframeTrack: ${nodeId}`);
        }
        node.applyManualKeyframeTrack(field as KeyframeField, track as ManualKeyframeTrackInput);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            manualKeyframeTracks: node.manualKeyframeTracks,
          },
        };
      }

      case "remove_manual_keyframe_track": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for remove_manual_keyframe_track");
        const field = request.params?.field;
        if (!field) throw new Error("field is required for remove_manual_keyframe_track");

        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support removeManualKeyframeTrack: ${nodeId}`);
        }
        node.removeManualKeyframeTrack(field as KeyframeField);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            manualKeyframeTracks: node.manualKeyframeTracks,
          },
        };
      }

      case "set_timeline_duration": {
        if (isFigJam()) {
          throw new Error("Motion/animation is not available in FigJam");
        }
        const nodeId = request.nodeIds && request.nodeIds[0];
        if (!nodeId) throw new Error("nodeIds is required for set_timeline_duration");
        const timelineId = request.params?.timelineId;
        const duration = request.params?.duration;
        if (typeof timelineId !== "string" || typeof duration !== "number") {
          throw new Error("timelineId and duration are required for set_timeline_duration");
        }

        const node = await getSceneNodeById(nodeId);
        if (!isMotionNode(node)) {
          throw new Error(`Node does not support setTimelineDuration: ${nodeId}`);
        }
        node.setTimelineDuration(timelineId, duration);
        return {
          type: request.type,
          requestId: request.requestId,
          data: {
            nodeId: node.id,
            timelines: node.timelines,
          },
        };
      }
      default:
        throw new Error(`Unknown request type: ${request.type}`);
    }
  } catch (error) {
    return {
      type: request.type,
      requestId: request.requestId,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const UI_WIDTH = 240;
const UI_EXPANDED_HEIGHT = 112;
/** Just the status bar: the collapsed ("minimized") window. */
const UI_COLLAPSED_HEIGHT = 36;
const UI_COLLAPSED_KEY = "ui-collapsed";
let uiCollapsed = false;

const applyUiSize = () => {
  figma.ui.resize(UI_WIDTH, uiCollapsed ? UI_COLLAPSED_HEIGHT : UI_EXPANDED_HEIGHT);
};

const postUiCollapseState = () => {
  figma.ui.postMessage({ type: "ui-collapse-state", payload: { collapsed: uiCollapsed } });
};
if (SKIP_INVISIBLE_INSTANCE_CHILDREN) {
  try {
    figma.skipInvisibleInstanceChildren = true;
  } catch (skipError) {
  }
}

// Start hidden so the window never flashes at full height before the stored
// collapsed state is restored. The iframe still loads and runs while hidden.
figma.showUI(__html__, { width: UI_WIDTH, height: UI_EXPANDED_HEIGHT, visible: false });

figma.clientStorage
  .getAsync(UI_COLLAPSED_KEY)
  .then((stored) => {
    // First launch (nothing stored yet) opens collapsed.
    uiCollapsed = stored === undefined ? true : stored === true;
  })
  .catch(() => {
    uiCollapsed = true;
  })
  .then(() => {
    applyUiSize();
    postUiCollapseState();
    figma.ui.show();
  });
sendStatus();

figma.on("selectionchange", () => {
  sendStatus();
});

figma.ui.onmessage = async (message) => {
  if (message.type === "ui-ready") {
    sendStatus();
    return;
  }

  if (message.type === "request-ui-state") {
    postUiCollapseState();
    return;
  }

  if (message.type === "set-ui-collapsed") {
    uiCollapsed = message.collapsed === true;
    applyUiSize();
    figma.clientStorage.setAsync(UI_COLLAPSED_KEY, uiCollapsed).catch(() => {
      // Persisting the preference is best-effort; the window is already resized.
    });
    return;
  }

  if (message.type === "server-request") {
    const req = message.payload as ServerRequest;
    // Auto-highlight target nodes on canvas immediately as request begins
    if (
      AUTO_HIGHLIGHT_ON_REQUEST &&
      Array.isArray(req.nodeIds) &&
      req.nodeIds.length > 0 &&
      req.type !== "get_node" &&
      req.type !== "get_layout_tree"
    ) {
      Promise.all(req.nodeIds.map((id) => getSceneNodeById(id).catch(() => null)))
        .then((nodes) => highlightNodesOnCanvas(nodes.filter(Boolean)))
        .catch(() => {});
    }
    let response: any;
    try {
      response = await handleRequest(message.payload as ServerRequest);
    } catch (err) {
      response = {
        type: req.type,
        requestId: req.requestId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    try {
      figma.ui.postMessage(response);
    } catch (err) {
      figma.ui.postMessage({
        type: response.type,
        requestId: response.requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
