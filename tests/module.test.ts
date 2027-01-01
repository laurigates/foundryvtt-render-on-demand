import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MODULE_ID } from '../src/constants';
import { fire, type HookMap, staticCanvas, stubHooks } from './helpers';

const readJson = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as Record<string, unknown>;

const lang = readJson('../lang/en.json');

/** Look an i18n key up in en.json, which may be flat or nested. */
function localize(key: string): unknown {
  if (key in lang) return lang[key];
  return key.split('.').reduce<any>((node, part) => node?.[part], lang);
}

let on: HookMap;
let once: HookMap;
let rod: typeof import('../src/gate').rod;
let settings: Map<string, any>;
let values: Record<string, unknown>;
let log: ReturnType<typeof vi.spyOn>;

/** Load the entry point fresh, as Foundry does, and run its `init` hook. */
beforeEach(async () => {
  vi.resetModules();
  ({ on, once } = stubHooks());
  settings = new Map();
  values = { enabled: true, settleFrames: 3, debug: false };
  vi.stubGlobal('game', {
    settings: {
      register: (module: string, key: string, options: unknown) => {
        expect(module).toBe('render-on-demand');
        settings.set(key, options);
      },
      get: (module: string, key: string) => (module === MODULE_ID ? values[key] : undefined),
    },
  });
  vi.stubGlobal('window', {});
  vi.stubGlobal('PIXI', { UPDATE_PRIORITY: { HIGH: 25 } });
  vi.stubGlobal('foundry', {});
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await import('../src/module');
  ({ rod } = await import('../src/gate'));
  fire(once, 'init');
  return () => log.mockRestore();
});

it('has the id the manifest declares', () => {
  expect(MODULE_ID).toBe(readJson('../module.json').id);
});

describe('init', () => {
  it('registers the render hooks and exposes the controller', () => {
    expect(on.has('canvasPan')).toBe(true);
    expect((window as any).__rod).toBe(rod);
    expect(log).toHaveBeenCalledWith('Render on Demand |', 'Initializing render-on-demand');
  });

  it('watches VFX from the start, before any canvas exists', () => {
    const play = () => {};
    class VFXEffect {}
    Object.assign(VFXEffect.prototype, { play });
    vi.stubGlobal('foundry', { canvas: { vfx: { VFXEffect } } });
    fire(once, 'init');
    expect((VFXEffect.prototype as any).play).not.toBe(play);
  });

  it('starts enabled, settling three frames, with zeroed stats', () => {
    expect(rod).toMatchObject({
      enabled: true,
      settleFrames: 3,
      debug: false,
      frameCountdown: 0,
      installed: false,
      stats: { skipped: 0, rendered: 0, requests: 0 },
    });
  });

  it.each([
    ['enabled', Boolean, true],
    ['settleFrames', Number, 3],
    ['debug', Boolean, false],
  ])('registers the client setting %s with localized text', (key, type, initial) => {
    const setting = settings.get(key);
    expect(setting).toMatchObject({
      scope: 'client',
      config: true,
      type,
      default: initial,
      requiresReload: false,
    });
    expect(localize(setting.name)).toEqual(expect.any(String));
    expect(localize(setting.hint)).toEqual(expect.any(String));
  });

  it('registers no other settings', () => {
    expect([...settings.keys()]).toEqual(['enabled', 'settleFrames', 'debug']);
  });
});

describe('changing a setting', () => {
  it('turns the gate off without a render, and on with at least five', () => {
    settings.get('enabled').onChange(false);
    expect(rod).toMatchObject({ enabled: false, frameCountdown: 0 });
    settings.get('enabled').onChange(true);
    expect(rod).toMatchObject({ enabled: true, frameCountdown: 5 });
  });

  it('forces settleFrames renders on enable when that is more than five', () => {
    settings.get('settleFrames').onChange(8);
    settings.get('enabled').onChange(true);
    expect(rod.frameCountdown).toBe(8);
  });

  it('treats an unusable settleFrames as zero', () => {
    settings.get('settleFrames').onChange('7');
    expect(rod.settleFrames).toBe(7);
    settings.get('settleFrames').onChange(Number.NaN);
    expect(rod.settleFrames).toBe(0);
  });

  it('toggles debug', () => {
    settings.get('debug').onChange(true);
    expect(rod.debug).toBe(true);
  });
});

it('getSetting reads this module’s setting', async () => {
  const { getSetting } = await import('../src/settings');
  values.settleFrames = 6;
  expect(getSetting('settleFrames')).toBe(6);
});

describe('the canvas lifecycle', () => {
  it('reads the settings and installs the gate on canvasReady', () => {
    const { canvas, draw } = staticCanvas();
    vi.stubGlobal('canvas', canvas);
    values = { enabled: false, settleFrames: 7, debug: true };
    fire(on, 'canvasReady');
    expect(rod).toMatchObject({
      enabled: false,
      settleFrames: 7,
      debug: true,
      installed: true,
      frameCountdown: 7,
    });
    expect(canvas.app.renderer.render).not.toBe(draw);
  });

  it('treats an unset settleFrames as zero', () => {
    vi.stubGlobal('canvas', staticCanvas().canvas);
    values = {};
    fire(on, 'canvasReady');
    expect(rod.settleFrames).toBe(0);
  });

  it('gates the new renderer when canvasReady fires again', () => {
    vi.stubGlobal('canvas', staticCanvas().canvas);
    fire(on, 'canvasReady');
    const next = staticCanvas();
    vi.stubGlobal('canvas', next.canvas);
    fire(on, 'canvasReady');
    rod.frameCountdown = 0;
    next.canvas.app.renderer.render(next.canvas.stage);
    expect(next.draw).not.toHaveBeenCalled();
  });

  it('removes the gate on canvasTearDown', () => {
    const { canvas } = staticCanvas();
    vi.stubGlobal('canvas', canvas);
    fire(on, 'canvasReady');
    fire(on, 'canvasTearDown');
    expect(rod.installed).toBe(false);
    expect(canvas.app.renderer.render.__rod_original).toBeUndefined();
  });
});
