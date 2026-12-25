import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  continuousActive,
  installGate,
  registerRenderHooks,
  rod,
  uninstallGate,
} from '../src/gate';
import { fire, staticCanvas, stubHooks } from './helpers';

const HIGH = 25;
const INTERACTIONS = ['pointermove', 'pointerdown', 'pointerup', 'wheel'];

let canvas: ReturnType<typeof staticCanvas>['canvas'];
let draw: ReturnType<typeof staticCanvas>['draw'];
let animations: Record<string, unknown>;

beforeEach(() => {
  ({ canvas, draw } = staticCanvas());
  animations = {};
  vi.stubGlobal('canvas', canvas);
  vi.stubGlobal('window', { __rod: rod });
  vi.stubGlobal('PIXI', { UPDATE_PRIORITY: { HIGH } });
  vi.stubGlobal('foundry', { canvas: { animation: { CanvasAnimation: { animations } } } });
  Object.assign(rod, {
    enabled: true,
    settleFrames: 3,
    debug: false,
    frameCountdown: 0,
    installed: false,
    stats: { skipped: 0, rendered: 0, requests: 0 },
    _latch: null,
    _view: null,
    _onInteract: null,
  });
});

/** Install the gate and use up the renders it forces, so the next one is gated. */
function installSettled(): void {
  installGate();
  rod.frameCountdown = 0;
  rod.stats.requests = 0;
}

const render = (target: unknown = canvas.stage, options?: unknown) =>
  canvas.app.renderer.render(target, options);

describe('requestRender', () => {
  it('uses settleFrames when no count is given', () => {
    rod.settleFrames = 4;
    rod.requestRender();
    expect(rod.frameCountdown).toBe(4);
  });

  it('raises the countdown but never lowers it, and counts every request', () => {
    rod.requestRender(5);
    rod.requestRender(2);
    expect(rod.frameCountdown).toBe(5);
    expect(rod.stats.requests).toBe(2);
  });
});

describe('continuousActive', () => {
  it('is false for a static scene', () => {
    expect(continuousActive()).toBe(false);
  });

  it('is false when the optional canvas parts are missing', () => {
    vi.stubGlobal('foundry', {});
    vi.stubGlobal('canvas', { ready: true });
    expect(continuousActive()).toBe(false);
  });

  it('is true while the canvas is missing or not ready', () => {
    canvas.ready = false;
    expect(continuousActive()).toBe(true);
    vi.stubGlobal('canvas', null);
    expect(continuousActive()).toBe(true);
  });

  it('is true when inspecting the canvas throws', () => {
    canvas.effects = {
      animateLightSources: true,
      allSources: () => {
        throw new Error('changed API');
      },
    };
    expect(continuousActive()).toBe(true);
  });

  it('is true while a CanvasAnimation runs', () => {
    animations['Token.abc.animate'] = {};
    expect(continuousActive()).toBe(true);
  });

  it('is true only while a video mesh plays', () => {
    canvas.primary.videoMeshes = new Set([null, {}, { sourceElement: { paused: true } }]);
    expect(continuousActive()).toBe(false);
    canvas.primary.videoMeshes.add({ sourceElement: { paused: false } });
    expect(continuousActive()).toBe(true);
  });

  describe.each([
    ['light', 'animateLightSources'],
    ['vision', 'animateVisionSources'],
  ])('%s sources', (kind, flag) => {
    const withSources = (sources: unknown[], enabled = true) => {
      canvas.effects = {
        [flag]: enabled,
        allSources: () => (kind === 'light' ? sources : []),
        visionSources: new Map(kind === 'vision' ? sources.map((s, i) => [String(i), s]) : []),
      };
    };

    it('is true for an active source with an animation type', () => {
      withSources([{ active: true, animation: { type: 'torch' } }]);
      expect(continuousActive()).toBe(true);
    });

    it('ignores inactive, unanimated and missing sources', () => {
      withSources([
        null,
        { active: false, animation: { type: 'torch' } },
        { active: true, animation: { type: null } },
        { active: true },
      ]);
      expect(continuousActive()).toBe(false);
    });

    it('ignores animated sources while the canvas has that animation off', () => {
      withSources([{ active: true, animation: { type: 'torch' } }], false);
      expect(continuousActive()).toBe(false);
    });
  });

  it('is false when effects offers no allSources function', () => {
    canvas.effects = { animateLightSources: true };
    expect(continuousActive()).toBe(false);
  });

  it('is true while weather effects are present', () => {
    canvas.weather = { weatherEffects: { children: [{}] } };
    expect(continuousActive()).toBe(true);
    canvas.weather = { weatherEffects: {} };
    expect(continuousActive()).toBe(false);
  });

  describe('animated filters', () => {
    /** A stage whose only filter sits `depth` levels below it. */
    const nest = (depth: number, filter: unknown): Record<string, unknown> =>
      depth === 0 ? { filters: [filter] } : { children: [null, nest(depth - 1, filter)] };

    it.each([0, 1, 4])('is true for an animated filter %i levels down', (depth) => {
      canvas.stage = nest(depth, { animated: true });
      expect(continuousActive()).toBe(true);
    });

    it('stops looking five levels down', () => {
      canvas.stage = nest(5, { animated: true });
      expect(continuousActive()).toBe(false);
    });

    it('ignores filters that are not animated', () => {
      canvas.stage = { filters: [null, {}, { animated: false }], children: [] };
      expect(continuousActive()).toBe(false);
    });

    it('is false in photosensitive mode, where those animations are off', () => {
      canvas.stage = nest(0, { animated: true });
      canvas.photosensitiveMode = true;
      expect(continuousActive()).toBe(false);
    });
  });
});

describe('the installed gate', () => {
  it('skips the main pass of a static scene', () => {
    installSettled();
    expect(render()).toBeUndefined();
    expect(draw).not.toHaveBeenCalled();
    expect(rod.stats).toEqual({ skipped: 1, rendered: 0, requests: 0 });
  });

  it('draws exactly the requested number of frames, then skips', () => {
    installSettled();
    rod.requestRender(2);
    expect(render(canvas.stage, 'options')).toBe('drawn');
    render();
    render();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw).toHaveBeenNthCalledWith(1, canvas.stage, 'options');
    expect(rod.stats).toMatchObject({ skipped: 1, rendered: 2 });
    expect(rod.frameCountdown).toBe(0);
  });

  it('draws for as long as something moves, without using up requested frames', () => {
    installSettled();
    animations.walk = {};
    render();
    render();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(rod.frameCountdown).toBe(0);
  });

  it.each([
    ['another display object', () => [{}]],
    ['a render texture', () => [canvas.stage, { renderTexture: {} }]],
  ])('never skips %s, nor counts it', (_name, args) => {
    installSettled();
    rod.frameCountdown = 0;
    canvas.app.renderer.render(...args());
    rod.frameCountdown = 2;
    canvas.app.renderer.render(...args());
    expect(draw).toHaveBeenCalledTimes(2);
    expect(rod.frameCountdown).toBe(2);
    expect(rod.stats).toMatchObject({ skipped: 0, rendered: 0 });
  });

  it('draws everything while disabled or without a controller', () => {
    installSettled();
    rod.enabled = false;
    render();
    vi.stubGlobal('window', {});
    render();
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('keeps the renderer as `this` of the original render', () => {
    let self: unknown;
    canvas.app.renderer.render = function (this: unknown) {
      self = this;
    } as typeof canvas.app.renderer.render;
    const { renderer } = canvas.app;
    installGate();
    render();
    expect(self).toBe(renderer);
  });
});

describe('installGate', () => {
  it('forces at least five frames, or settleFrames when that is more', () => {
    installGate();
    expect(rod.frameCountdown).toBe(5);
    uninstallGate();
    rod.settleFrames = 9;
    installGate();
    expect(rod.frameCountdown).toBe(9);
  });

  it('wraps the renderer once', () => {
    installGate();
    const wrapped = canvas.app.renderer.render;
    installGate();
    expect(canvas.app.renderer.render).toBe(wrapped);
    expect(canvas.app.ticker.add).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a renderer', () => {
    vi.stubGlobal('canvas', { app: {} });
    installGate();
    expect(rod.installed).toBe(false);
    vi.stubGlobal('canvas', null);
    expect(() => installGate()).not.toThrow();
  });

  it('works without a view to listen on', () => {
    canvas.app.view = null;
    installGate();
    expect(rod.installed).toBe(true);
    expect(rod._view).toBeNull();
  });

  it('logs only in debug mode', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    installGate();
    expect(log).not.toHaveBeenCalled();
    uninstallGate();
    rod.debug = true;
    installGate();
    expect(log).toHaveBeenCalledWith('Render on Demand | gate installed');
    log.mockRestore();
  });

  describe('pending render flags', () => {
    const tick = () => canvas.app.ticker.add.mock.calls[0]?.[0]();

    it('are sampled at HIGH priority, before Foundry clears them', () => {
      installGate();
      expect(canvas.app.ticker.add).toHaveBeenCalledWith(rod._latch, undefined, HIGH);
    });

    it.each(['OBJECTS', 'INTERFACE', 'PERCEPTION'])('request a render for %s', (queue) => {
      installSettled();
      canvas.pendingRenderFlags?.[queue]?.add({});
      tick();
      expect(rod.frameCountdown).toBe(3);
    });

    it('add up across queues instead of cancelling out', () => {
      installSettled();
      for (const queue of Object.values(canvas.pendingRenderFlags ?? {})) queue?.add({});
      tick();
      expect(rod.frameCountdown).toBe(3);
      rod.frameCountdown = 0;
      canvas.pendingRenderFlags = { OBJECTS: new Set(), INTERFACE: new Set([1]) };
      tick();
      expect(rod.frameCountdown).toBe(3);
    });

    it('request nothing when every queue is empty or missing', () => {
      installSettled();
      tick();
      canvas.pendingRenderFlags = {};
      tick();
      canvas.pendingRenderFlags = null;
      tick();
      vi.stubGlobal('canvas', null);
      tick();
      expect(rod.stats.requests).toBe(0);
    });
  });

  it.each(INTERACTIONS)('requests a render on %s, with a passive listener', (event) => {
    const add = vi.spyOn(canvas.app.view as EventTarget, 'addEventListener');
    installSettled();
    canvas.app.view?.dispatchEvent(new Event(event));
    expect(rod.stats.requests).toBe(1);
    expect(add).toHaveBeenCalledWith(event, expect.any(Function), { passive: true });
  });
});

describe('uninstallGate', () => {
  it('restores the renderer, the ticker and the listeners', () => {
    const { view } = canvas.app;
    installSettled();
    const latch = rod._latch;
    uninstallGate();

    render();
    render();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(canvas.app.renderer.render.__rod_original).toBeUndefined();
    expect(canvas.app.ticker.remove).toHaveBeenCalledExactlyOnceWith(latch);
    for (const event of INTERACTIONS) view?.dispatchEvent(new Event(event));
    expect(rod.stats.requests).toBe(0);
    expect(rod).toMatchObject({ installed: false, _latch: null, _view: null, _onInteract: null });
  });

  it('leaves a renderer it did not wrap alone', () => {
    const { render: original } = canvas.app.renderer;
    uninstallGate();
    expect(canvas.app.renderer.render).toBe(original);
    expect(canvas.app.ticker.remove).not.toHaveBeenCalled();
  });

  it('removes the listeners and resets even when the canvas is already gone', () => {
    const { view } = canvas.app;
    installSettled();
    vi.stubGlobal('canvas', null);
    uninstallGate();
    view?.dispatchEvent(new Event('wheel'));
    expect(rod.stats.requests).toBe(0);
    expect(rod.installed).toBe(false);
  });

  it('resets even when tearing down throws', () => {
    installGate();
    canvas.app.ticker.remove.mockImplementation(() => {
      throw new Error('destroyed');
    });
    expect(() => uninstallGate()).not.toThrow();
    expect(rod.installed).toBe(false);
  });
});

describe('registerRenderHooks', () => {
  it.each([
    'canvasPan',
    'lightingRefresh',
    'sightRefresh',
    'canvasInit',
    'refreshToken',
    'controlToken',
    'hoverToken',
    'targetToken',
    'updateToken',
    ...[
      'Tile',
      'Drawing',
      'Wall',
      'AmbientLight',
      'AmbientSound',
      'Note',
      'MeasuredTemplate',
      'Region',
    ].flatMap((type) => [`refresh${type}`, `draw${type}`]),
    'drawLayer',
    'refreshLighting',
    'refreshVision',
    'refreshRuler',
    'moveToken',
  ])('requests a render on %s', (hook) => {
    const { on } = stubHooks();
    registerRenderHooks();
    fire(on, hook);
    expect(rod.frameCountdown).toBe(3);
    expect(rod.stats.requests).toBe(1);
  });
});
