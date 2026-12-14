/* Настройки поведения: сохранение и возврат в попап.
 *
 * Жалоба: «ползунки каждый раз выкл». Причина в коде: publicState() не отдавал
 * mtuAuto, попап получал undefined и через 4 с после сохранения возвращал
 * переключатель в состояние, которое нарисовал сам.
 *
 * Run: node --test extension/tests/prefs.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

function boot(storage = {}) {
  const noop = () => {};
  const store = { ...JSON.parse(JSON.stringify(storage)) };
  const captured = {};
  const ctx = vm.createContext({
    browser: {
      proxy: { onRequest: { addListener: noop }, onError: { addListener: noop } },
      storage: { local: {
        get: async (k) => (k ? { [k]: store[k] } : { ...store }),
        set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))),
      } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      alarms: { create: async () => {}, onAlarm: { addListener: noop } },
      tabs: { onRemoved: { addListener: noop }, query: async () => [] },
      runtime: {
        lastError: null,
        onMessage: { addListener: (fn) => { captured.onMessage = fn; } },
        onStartup: { addListener: noop }, onInstalled: { addListener: noop },
        sendMessage: async () => {}, getPlatformInfo: async () => ({ os: "linux" }),
        connectNative: () => { throw new Error("нет хоста"); },
      },
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    atob, btoa, Blob, Response, TextDecoder, URL, DecompressionStream, Map, Promise, Date,
  });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/vpnparse.js"), "utf8"), ctx, { filename: "vpnparse.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/sites.js"), "utf8"), ctx, { filename: "sites.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, store, send: (m) => captured.onMessage(m) };
}

async function ready(ctx) {
  await vm.runInContext("ready", ctx);
}

test("publicState отдаёт mtuAuto и mtu — иначе переключатель не знает правду", async () => {
  const { ctx, send } = boot();
  await ready(ctx);
  const st = await send({ cmd: "getState" });
  assert.equal(typeof st.state.mtuAuto, "boolean", "поле mtuAuto обязано быть в состоянии");
  assert.equal(st.state.mtuAuto, true, "по умолчанию подбор MTU включён");
  assert.equal(st.state.mtu, 0);
});

test("выключенный подбор MTU переживает сохранение и обновление состояния", async () => {
  const { ctx, send, store } = boot();
  await ready(ctx);
  const saved = await send({ cmd: "savePrefs", mtuAuto: false, autoConnect: false });
  assert.equal(saved.ok, true);
  assert.equal(saved.state.mtuAuto, false, "ответ на сохранение обязан вернуть новое значение");
  assert.equal(saved.state.autoConnect, false);

  // следующий refresh (попап делает его каждые 4 с) не должен «включать» обратно
  const refreshed = await send({ cmd: "refresh" });
  assert.equal(refreshed.state.mtuAuto, false);
  assert.equal(refreshed.state.autoConnect, false);

  // и это лежит в хранилище, а не только в памяти
  const disk = store.settings || store.awgbv_settings || Object.values(store)[0];
  assert.equal(disk.mtuAuto, false);
  assert.equal(disk.autoConnect, false);
});

test("включённые переключатели после перезагрузки настроек остаются включёнными", async () => {
  const first = boot({ settings: { settingsVersion: 2, autoConnect: false, mtuAuto: false } });
  await ready(first.ctx);
  await first.send({ cmd: "savePrefs", autoConnect: true, mtuAuto: true });

  // новый «запуск браузера»: тот же storage, новый контекст
  const again = boot(first.store);
  await ready(again.ctx);
  const st = await again.send({ cmd: "getState" });
  assert.equal(st.state.autoConnect, true);
  assert.equal(st.state.mtuAuto, true);
});

test("порт туннеля сохраняется вместе с переключателями и не обнуляется", async () => {
  const { ctx, send } = boot();
  await ready(ctx);
  await send({ cmd: "savePrefs", listenPort: 1080, mtuAuto: true });
  const st = await send({ cmd: "refresh" });
  assert.equal(st.state.listenPort, 1080);
});
