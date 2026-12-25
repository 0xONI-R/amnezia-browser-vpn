/* Node-based tests for optional host permissions.
 *
 * host_permissions больше не запрашиваются при установке: доступ к сайтам —
 * необязательное разрешение. Без него proxy.onRequest не регистрируется (Firefox
 * всё равно не вызывает слушатель), поэтому туннель не должен «подниматься вхолостую».
 *
 * Run: node --test extension/tests/permission.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

function stubBrowser({ granted = false, storage = {} } = {}) {
  const listeners = [];
  const added = [];
  const removed = [];
  const noop = () => {};
  const promise = () => Promise.resolve();
  let grantedFlag = granted;
  return {
    __listeners: listeners,
    __setGranted(value) {
      grantedFlag = value;
      for (const fn of value ? added : removed) fn();
    },
    proxy: {
      onRequest: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        },
      },
      onError: { addListener: noop },
    },
    permissions: {
      contains: async () => grantedFlag,
      request: async () => grantedFlag,
      onAdded: { addListener: (fn) => added.push(fn) },
      onRemoved: { addListener: (fn) => removed.push(fn) },
    },
    storage: { local: { get: async () => storage, set: async () => {} } },
    action: { setBadgeText: promise, setBadgeBackgroundColor: promise, setTitle: promise },
    alarms: { create: promise, onAlarm: { addListener: noop } },
    tabs: { onRemoved: { addListener: noop }, query: async () => [] },
    runtime: {
      lastError: null,
      onMessage: { addListener: noop },
      onStartup: { addListener: noop },
      onInstalled: { addListener: noop },
      sendMessage: async () => {},
      connectNative: () => {
        throw new Error("no native host in tests");
      },
    },
  };
}

function loadBackground(opts) {
  const browser = stubBrowser(opts);
  const ctx = vm.createContext({
    browser,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    atob,
    btoa,
    Blob,
    Response,
    TextDecoder,
    URL,
    DecompressionStream,
    Map,
    Promise,
  });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/vpnparse.js"), "utf8"), ctx, { filename: "vpnparse.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/sites.js"), "utf8"), ctx, { filename: "sites.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, browser };
}

const ev = (ctx, expr) => vm.runInContext(expr, ctx);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("без разрешения proxy.onRequest не регистрируется", async () => {
  const { ctx, browser } = loadBackground({ granted: false });
  await ev(ctx, "ready");
  assert.equal(ev(ctx, "hostPermission"), false);
  assert.equal(ev(ctx, "proxyListenerRegistered"), false);
  assert.equal(browser.__listeners.length, 0);
});

test("с выданным разрешением слушатель регистрируется", async () => {
  const { ctx, browser } = loadBackground({ granted: true });
  await ev(ctx, "ready");
  assert.equal(ev(ctx, "hostPermission"), true);
  assert.equal(browser.__listeners.length, 1);
});

test("connectOnce без разрешения не поднимает туннель и говорит почему", async () => {
  const { ctx } = loadBackground({ granted: false });
  await ev(ctx, "ready");
  const res = await ev(ctx, "connectOnce()");
  assert.equal(res.ok, false);
  assert.match(res.error, /разрешен/i);
  assert.equal(ev(ctx, "state.tunnel.running"), false);
  assert.equal(ev(ctx, "state.tunnel.state"), "error");
});

test("включённый без разрешения туннель снимается при старте", async () => {
  const storage = { settings: { enabled: true, autoConnect: true, settingsVersion: 2 } };
  const { ctx } = loadBackground({ granted: false, storage });
  await ev(ctx, "ready");
  assert.equal(ev(ctx, "state.settings.enabled"), false);
  assert.match(ev(ctx, "state.lastError"), /разрешен/i);
});

test("выдача разрешения после запроса включает слушатель и туннель", async () => {
  const storage = { settings: { enabled: true, autoConnect: true, settingsVersion: 2, profiles: [{ id: "p1", name: "t", profile: {} }], activeProfileId: "p1" } };
  const { ctx, browser } = loadBackground({ granted: false, storage });
  await ev(ctx, "ready");
  assert.equal(browser.__listeners.length, 0);
  // как после permissions.request() из попапа: пока тыква ждала, попап закрылся —
  // туннель поднимает фон по onAdded
  ev(ctx, "state.settings.enabled = true");
  browser.__setGranted(true);
  await tick();
  await tick();
  assert.equal(ev(ctx, "hostPermission"), true);
  assert.equal(browser.__listeners.length, 1);
  const connecting = await ev(ctx, "state.connecting || state.tunnel.state === 'connecting' || state.tunnel.running");
  assert.equal(connecting, true);
});

test("отзыв разрешения снимает слушатель и выключает туннель", async () => {
  const storage = { settings: { enabled: true, autoConnect: true, settingsVersion: 2 } };
  const { ctx, browser } = loadBackground({ granted: true, storage });
  await ev(ctx, "ready");
  assert.equal(browser.__listeners.length, 1);
  browser.__setGranted(false);
  await tick();
  await tick();
  await tick();
  assert.equal(ev(ctx, "hostPermission"), false);
  assert.equal(browser.__listeners.length, 0);
  assert.equal(ev(ctx, "state.settings.enabled"), false);
});
