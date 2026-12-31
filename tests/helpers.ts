import { vi } from 'vitest';

/** Handlers a test's `Hooks` double has collected, by hook name. */
export type HookMap = Map<string, Array<(...args: unknown[]) => unknown>>;

/** Replace the global `Hooks` with one that records handlers so tests can fire them. */
export function stubHooks(): { on: HookMap; once: HookMap } {
  const on: HookMap = new Map();
  const once: HookMap = new Map();
  const into = (map: HookMap) => (hook: string, fn: (...args: unknown[]) => unknown) => {
    map.set(hook, [...(map.get(hook) ?? []), fn]);
    return 1;
  };
  vi.stubGlobal('Hooks', { on: into(on), once: into(once), off: vi.fn() });
  return { on, once };
}

/** Call every handler registered for `hook`; throws when there is none. */
export function fire(map: HookMap, hook: string): void {
  const handlers = map.get(hook);
  if (!handlers?.length) throw new Error(`no handler registered for ${hook}`);
  for (const handler of handlers) handler();
}

/**
 * A ready canvas showing a static scene, with the parts the gate reads: nothing
 * animates, so `continuousActive()` is false until a test adds a motion source.
 */
export function staticCanvas() {
  const draw = vi.fn((_displayObject: unknown, _options?: unknown) => 'drawn');
  const canvas = {
    ready: true,
    photosensitiveMode: false,
    stage: { filters: null, children: [] } as Record<string, unknown>,
    primary: { videoMeshes: new Set<unknown>() },
    effects: {
      animateLightSources: true,
      animateVisionSources: true,
      allSources: () => [] as unknown[],
      visionSources: new Map<string, unknown>(),
    } as Record<string, unknown> | null,
    weather: { weatherEffects: { children: [] as unknown[] } } as Record<string, unknown> | null,
    pendingRenderFlags: {
      OBJECTS: new Set<unknown>(),
      INTERFACE: new Set<unknown>(),
      PERCEPTION: new Set<unknown>(),
    } as Record<string, Set<unknown> | undefined> | null,
    tokens: null as Record<string, unknown> | null,
    controls: null as Record<string, unknown> | null,
    transition: null as Record<string, unknown> | null,
    app: {
      renderer: { render: draw as ((...args: unknown[]) => unknown) & Record<string, unknown> },
      ticker: { add: vi.fn(), remove: vi.fn() },
      view: new EventTarget() as EventTarget | null,
    },
  };
  return { canvas, draw };
}
