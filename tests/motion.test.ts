import { beforeEach, describe, expect, it, vi } from 'vitest';
import { continuousActive, watchPlayback } from '../src/motion';
import { staticCanvas } from './helpers';

const SHAKE = Symbol.for('foundry.canvas.animation.CanvasShakeEffect');

let canvas: ReturnType<typeof staticCanvas>['canvas'];
let animations: Record<string | symbol, unknown>;

beforeEach(() => {
  ({ canvas } = staticCanvas());
  animations = {};
  vi.stubGlobal('canvas', canvas);
  vi.stubGlobal('game', { user: { targets: new Set() } });
  vi.stubGlobal('foundry', { canvas: { animation: { CanvasAnimation: { animations } } } });
  continuousActive(); // forget the cursors of the previous test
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

  it.each(['Token.abc.animate', Symbol('unnamed')])(
    'is true while CanvasAnimation %s runs',
    (key) => {
      animations[key] = {};
      expect(continuousActive()).toBe(true);
      delete animations[key];
      expect(continuousActive()).toBe(false);
    },
  );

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

    it('prefers isAnimated, which vision modes set without an animation type', () => {
      withSources([{ active: true, isAnimated: true }]);
      expect(continuousActive()).toBe(true);
      withSources([{ active: true, isAnimated: false, animation: { type: 'torch' } }]);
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

    it.each([0, 1, 5])('is true for an animated filter %i levels down', (depth) => {
      canvas.stage = nest(depth, { animated: true });
      expect(continuousActive()).toBe(true);
    });

    it('stops looking six levels down', () => {
      canvas.stage = nest(6, { animated: true });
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

  it('is true while the user has a target', () => {
    (game.user.targets as Set<unknown>).add({});
    expect(continuousActive()).toBe(true);
  });

  it('is true while a token is dragged', () => {
    canvas.tokens = { preview: { children: [{}] } };
    expect(continuousActive()).toBe(true);
    canvas.tokens = { preview: { children: [] } };
    expect(continuousActive()).toBe(false);
  });

  it.each([
    [true, 'spins', { visible: true, animation: { spin: 1 } }],
    [true, 'pulses', { visible: true, animation: { spin: 0, pulse: { speed: 1 } } }],
    [true, 'plays a video', { visible: true, mesh: { sourceElement: { paused: false } } }],
    [false, 'is hidden', { visible: false, animation: { spin: 1 } }],
    [false, 'stands still', { visible: true, animation: { spin: 0, pulse: { speed: 0 } } }],
    [false, 'has no animation or mesh', { visible: true }],
    [false, 'is not drawn yet', null],
  ])('is %s for a turn marker that %s', (moving, _name, marker) => {
    canvas.tokens = { turnMarkers: new Set([{ turnMarker: marker }]) };
    expect(continuousActive()).toBe(moving);
  });

  it.each([
    [true, 2],
    [true, 4],
    [true, 8],
    [true, 16],
    [false, 1],
    [false, 0],
  ])('is %s for token ring effects %i', (moving, effects) => {
    canvas.tokens = { placeables: [{}, { ring: null }, { ring: { effects } }] };
    expect(continuousActive()).toBe(moving);
  });

  describe('cursors of other users', () => {
    const show = (...children: unknown[]) => {
      canvas.controls = { cursors: { children } };
    };

    /** A cursor at (10, 10) heading for a world point that maps to (x, y) on screen. */
    const heading = (x: number, y: number) => ({
      visible: true,
      _updatePosition: true,
      position: { x: 10, y: 10 },
      target: { x: x - 5, y: y - 5 },
    });

    beforeEach(() => {
      canvas.stage.worldTransform = {
        apply: (p: { x: number; y: number }) => ({ x: p.x + 5, y: p.y + 5 }),
      };
    });

    it.each([
      [true, 'glides right', heading(10.5, 10)],
      [true, 'glides up', heading(10, 9.5)],
      [false, 'has arrived', heading(10.005, 10)],
      [false, 'has no update pending', { ...heading(50, 50), _updatePosition: false }],
      [true, 'has an unknown target', { visible: true, _updatePosition: true }],
    ])('keep it %s for a cursor that %s', (moving, _name, cursor) => {
      show(cursor);
      continuousActive();
      expect(continuousActive()).toBe(moving);
    });

    it('count once when they appear or disappear, then rest', () => {
      const cursor = { visible: true, _updatePosition: false };
      show(null, cursor);
      expect([continuousActive(), continuousActive()]).toEqual([true, false]);
      cursor.visible = false;
      expect([continuousActive(), continuousActive()]).toEqual([true, false]);
    });

    it('do not count while hidden', () => {
      show({ visible: false, _updatePosition: true });
      expect(continuousActive()).toBe(false);
    });
  });

  it('is true while a shake is active on anything in the tree', () => {
    const shake = { active: true };
    canvas.stage = { children: [{ [SHAKE]: shake }] };
    expect(continuousActive()).toBe(true);
    shake.active = false;
    expect(continuousActive()).toBe(false);
  });

  it('ignores what a hidden branch contains', () => {
    const _hoverFadeState = { hovered: true, faded: false, fading: false };
    canvas.stage = { children: [{ visible: false, children: [{ _hoverFadeState }] }] };
    expect(continuousActive()).toBe(false);
  });

  it.each([
    [true, 'waiting to fade', { hovered: true, faded: false, fading: false }],
    [true, 'fading', { hovered: true, faded: true, fading: true }],
    [false, 'faded', { hovered: true, faded: true, fading: false }],
    [false, 'not hovered', { hovered: false, faded: false, fading: false }],
  ])('is %s for a roof that is %s', (moving, _name, _hoverFadeState) => {
    canvas.stage = { children: [{ _hoverFadeState }] };
    expect(continuousActive()).toBe(moving);
  });
});

describe('watchPlayback', () => {
  /** Something whose method returns a promise the test settles. */
  function playable() {
    const settle = { resolve: () => {}, reject: () => {} };
    const calls: unknown[][] = [];
    const method = function (this: unknown, ...args: unknown[]) {
      calls.push([this, ...args]);
      return new Promise<string>((resolve, reject) => {
        settle.resolve = () => resolve('done');
        settle.reject = () => reject(new Error('failed'));
      });
    };
    return { settle, calls, method };
  }

  it('does nothing when the APIs are missing, as on v13', () => {
    for (const value of [{}, undefined]) {
      vi.stubGlobal('foundry', value);
      vi.stubGlobal('canvas', undefined);
      expect(() => watchPlayback()).not.toThrow();
    }
  });

  it.each(['transition', 'VFXEffect'])('%s counts as motion until it settles', async (kind) => {
    const { settle, calls, method } = playable();
    class VFXEffect {
      play = undefined;
    }
    const target: any = kind === 'transition' ? { run: method } : VFXEffect.prototype;
    const name = kind === 'transition' ? 'run' : 'play';
    target[name] = method;
    if (kind === 'transition') canvas.transition = target;
    else foundry.canvas.vfx = { VFXEffect };
    watchPlayback();
    const wrapped = target[name];
    watchPlayback();
    expect(target[name]).toBe(wrapped);

    for (const end of ['resolve', 'reject'] as const) {
      calls.length = 0;
      const result = target[name]('option');
      expect(calls).toEqual([[target, 'option']]);
      expect(continuousActive()).toBe(true);
      settle[end]();
      if (end === 'resolve') await expect(result).resolves.toBe('done');
      else await expect(result).rejects.toThrow('failed');
      expect(continuousActive()).toBe(false);
    }
  });

  it('a particle generator counts until it leaves the ticker', () => {
    class ParticleGenerator {
      _tickerAttached = false;
      options: unknown;
      start(options: unknown) {
        this.options = options;
        this._tickerAttached = true;
      }
    }
    foundry.canvas.animation.ParticleGenerator = ParticleGenerator;
    watchPlayback();
    const generator = new ParticleGenerator();
    expect(continuousActive()).toBe(false);
    generator.start({ spawn: 1 });
    expect(generator.options).toEqual({ spawn: 1 });
    expect(continuousActive()).toBe(true);
    generator._tickerAttached = false;
    expect(continuousActive()).toBe(false);
  });
});
