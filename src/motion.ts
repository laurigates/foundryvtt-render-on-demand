// Motion detection — is anything on the canvas changing that sets no render flag?
//
// Checked on 14.369 by running each effect with the gate on. Several of these
// read underscore-prefixed fields because core offers no public signal; each
// such check falls back to "not moving" when the field is absent, so recheck
// them on a new Foundry build.

/** A source of motion. True while it is changing what is on screen. */
type MotionCheck = (c: any) => boolean;

/** Core stores the active shake on its target under this registered symbol. */
const SHAKE = Symbol.for('foundry.canvas.animation.CanvasShakeEffect');

/** Token ring effect bits that animate: pulse, gradient, wave, invisibility. */
const ANIMATED_RING_EFFECTS = 2 | 4 | 8 | 16;

/** How far below the stage to look: token and tile meshes sit five levels down. */
const MAX_DEPTH = 5;

const isPlaying = (media: any): boolean => media?.paused === false;

function some(items: Iterable<any> | null | undefined, test: (item: any) => unknown): boolean {
  for (const item of items ?? []) if (item && test(item)) return true;
  return false;
}

// --- Playback with no running-state flag: watched by wrapping its public API ---

let playing = 0;
const generators = new Set<any>();
const watched = new WeakSet<object>();

/** Replace `target[method]` with a wrapper from `wrap`, once per target. */
function wrapOnce(target: any, method: string, wrap: (original: any) => any): void {
  if (typeof target?.[method] !== 'function' || watched.has(target)) return;
  watched.add(target);
  target[method] = wrap(target[method]);
}

/** Count a call as playing until the promise it returns settles. */
const untilSettled = (original: any) =>
  function (this: unknown, ...args: unknown[]) {
    const result = original.apply(this, args);
    const done = () => {
      playing--;
    };
    playing++;
    Promise.resolve(result).then(done, done);
    return result;
  };

const rememberGenerator = (original: any) =>
  function (this: unknown, ...args: unknown[]) {
    generators.add(this);
    return original.apply(this, args);
  };

/** Start watching scene transitions, VFX and particle generators. Idempotent. */
export function watchPlayback(): void {
  // A transition waits for the next main-stage render to capture the new scene,
  // so with the gate closed it would never finish.
  // Read through globalThis: `canvas` may not be declared yet during `init`.
  wrapOnce((globalThis as any).canvas?.transition, 'run', untilSettled);
  wrapOnce(foundry?.canvas?.vfx?.VFXEffect?.prototype, 'play', untilSettled);
  wrapOnce(foundry?.canvas?.animation?.ParticleGenerator?.prototype, 'start', rememberGenerator);
}

/** A soft-stopped generator stays on the ticker until its last particle dies. */
function generatorRunning(): boolean {
  for (const g of generators) if (!g._tickerAttached) generators.delete(g);
  return generators.size > 0;
}

// --- Checks on canvas state ---

/** Visible cursors at the last check: hiding one leaves its image behind. */
let visibleCursors = 0;

/** Screen distance in pixels under which a gliding cursor counts as arrived. */
const ARRIVED = 0.01;

/**
 * Is the cursor still gliding to its target? Core sets `_updatePosition` on
 * every frame, so that alone would keep the gate open while a cursor is shown.
 */
function cursorGliding(cursor: any, stage: any): boolean {
  if (!cursor._updatePosition) return false;
  if (!cursor.target) return true; // cannot tell → render
  const to = stage.worldTransform.apply(cursor.target);
  return Math.hypot(to.x - cursor.position.x, to.y - cursor.position.y) > ARRIVED;
}

function cursorsMoving(c: any): boolean {
  let visible = 0;
  let moving = false;
  for (const cursor of c.controls?.cursors?.children ?? []) {
    if (!cursor?.visible) continue;
    visible++;
    if (cursorGliding(cursor, c.stage)) moving = true;
  }
  const changed = visible !== visibleCursors;
  visibleCursors = visible;
  return moving || changed;
}

/** `isAnimated` covers vision modes; lights without it name an animation type. */
const sourceAnimated = (s: any) => s.active && (s.isAnimated ?? s.animation?.type);

/** `canvas.tokens.turnMarkers` holds the tokens that have a marker. */
function turnMarkerMoving({ turnMarker: marker }: any): boolean {
  if (!marker?.visible) return false;
  const { spin, pulse } = marker.animation ?? {};
  return Boolean(spin || pulse?.speed || isPlaying(marker.mesh?.sourceElement));
}

/**
 * Search the display tree for shakes, hover fades and animated filters. Hidden
 * branches are skipped: a roof hidden mid-hover never finishes its fade.
 */
function treeMoving(node: any, filtersAnimate: boolean, depth = 0): boolean {
  if (!node || depth > MAX_DEPTH || node.visible === false) return false;
  if (node[SHAKE]?.active) return true;
  const fade = node._hoverFadeState;
  if (fade && (fade.fading || fade.faded !== fade.hovered)) return true;
  if (filtersAnimate && some(node.filters, (f) => f.animated === true)) return true;
  return some(node.children, (child) => treeMoving(child, filtersAnimate, depth + 1));
}

const checks: MotionCheck[] = [
  // Runs first and always, because it compares against its previous call.
  cursorsMoving,

  () => playing > 0,
  generatorRunning,

  // Movement, fades, pings, scrolling text, darkness. Core keys unnamed
  // animations with a Symbol, which Object.keys would not list.
  () => {
    const animations = foundry?.canvas?.animation?.CanvasAnimation?.animations;
    return Boolean(animations) && Reflect.ownKeys(animations).length > 0;
  },

  // Video tiles and backgrounds.
  (c) => some(c.primary?.videoMeshes, (m) => isPlaying(m.sourceElement)),

  // `animateLightSources` / `animateVisionSources` are true by default, so each
  // source must be checked too, or the gate would never close.
  (c) => Boolean(c.effects?.animateLightSources) && some(c.effects.allSources?.(), sourceAnimated),
  (c) =>
    Boolean(c.effects?.animateVisionSources) &&
    some(c.effects.visionSources?.values(), sourceAnimated),

  // Rain, snow and fog animate for as long as they exist.
  (c) => c.weather?.weatherEffects?.children?.length > 0,

  // The arrows around the user's own targets pulse.
  () => game.user?.targets?.size > 0,

  (c) => some(c.tokens?.turnMarkers, turnMarkerMoving),
  (c) => some(c.tokens?.placeables, (t) => t.ring?.effects & ANIMATED_RING_EFFECTS),

  // Drag previews: the ruler's dashes move while a path is being searched.
  (c) => c.tokens?.preview?.children?.length > 0,

  // Photosensitive mode turns filter animation off.
  (c) => treeMoving(c.stage, !c.photosensitiveMode),
];

/**
 * MUST return true for any ongoing motion, or that subsystem freezes.
 * When unsure, or when a check throws, render.
 */
export function continuousActive(): boolean {
  try {
    const c = canvas;
    if (!c?.ready) return true;
    return checks.some((check) => check(c));
  } catch (_e) {
    return true;
  }
}
