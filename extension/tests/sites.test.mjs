/* Списки сайтов: один матчер для фона и попапа.
 *
 * Аудит нашёл три расхождения сразу: фон сравнивал строки как есть (запись
 * «example.com:8080» или «https://example.com/» молча не срабатывала), попап считал
 * иначе и показывал в карточке «Этот сайт» противоположное реальной маршрутизации,
 * а «Сохранить» с мусором в поле массового импорта стирал сохранённый список.
 *
 * Run: node --test extension/tests/sites.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

function loadSites() {
  const ctx = vm.createContext({ URL, console });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/sites.js"), "utf8"), ctx, { filename: "sites.js" });
  return vm.runInContext("AwgbvSites", ctx);
}

const S = loadSites();

test("запись списка нормализуется: схема, порт, путь, регистр, IDN", () => {
  assert.equal(S.normalizeEntry("https://VK.com/watch?v=1"), "vk.com");
  assert.equal(S.normalizeEntry("example.com:8080"), "example.com");
  assert.equal(S.normalizeEntry("  Example.COM.  "), "example.com");
  assert.equal(S.normalizeEntry("//example.com/path"), "example.com");
  assert.equal(S.normalizeEntry("яндекс.рф"), "xn--d1acpjx3f.xn--p1ai");
  assert.equal(S.normalizeEntry("*.chat.example.org"), "*.chat.example.org");
  assert.equal(S.normalizeEntry("com"), "", "одна метка накрывала бы целую зону");
  assert.equal(S.normalizeEntry("не url"), "");
  assert.equal(S.normalizeEntry(""), "");
});

test("сопоставление: apex, поддомены, границы меток, wildcard", () => {
  assert.equal(S.matchesSite("example.com", "example.com"), true);
  assert.equal(S.matchesSite("sub.example.com", "example.com"), true);
  assert.equal(S.matchesSite("notexample.com", "example.com"), false, "граница по точке");
  assert.equal(S.matchesSite("example.com.evil.net", "example.com"), false);
  assert.equal(S.matchesSite("chat.example.org", "*.chat.example.org"), false, "*.x — только поддомены");
  assert.equal(S.matchesSite("a.chat.example.org", "*.chat.example.org"), true);
  assert.equal(S.matchesSite("example.com", "example.com:8080"), true, "порт в записи не мешает");
  assert.equal(S.matchesSite("example.com", "https://example.com/"), true, "схема и путь не мешают");
  assert.equal(S.matchesSite("xn--d1acpjx3f.xn--p1ai", "яндекс.рф"), true);
  assert.equal(S.matchesSite("localhost", "localhost"), true);
});

test("приоритет списков: «Напрямую» побеждает, режим выводится из «Через VPN»", () => {
  const both = { whitelist: ["example.com"], blacklist: ["secret.example.com"] };
  assert.equal(S.classify("secret.example.com", both), "direct");
  assert.equal(S.classify("example.com", both), "tunnel");
  assert.equal(S.classify("other.org", both), "direct");
  assert.equal(S.classify("other.org", { whitelist: [], blacklist: [] }), "tunnel");
  assert.equal(S.classify("other.org", { whitelist: ["example.com"], blacklist: [] }), "direct");
  // решение того же матчера, что и в фоне — это и есть исправление расхождения
  assert.equal(S.classify("www.youtube.com", { whitelist: ["youtube.com"], blacklist: [] }), "tunnel");
  assert.equal(S.classify("www.youtube.com", { whitelist: ["www.youtube.com"], blacklist: ["youtube.com"] }), "direct");
});

test("cleanList: мусор отбрасывается, дубли схлопываются", () => {
  const clean = S.cleanList(["  YouTube.com ", "youtube.com", "яндекс.рф", "https://vk.com/", "!!!", ""]);
  assert.deepEqual(JSON.parse(JSON.stringify(clean)),
    ["youtube.com", "xn--d1acpjx3f.xn--p1ai", "vk.com"]);
  assert.equal(S.cleanList("youtube.com"), null, "не массив — отдельный случай");
});

test("splitSites делит и по пробелам: «youtube.com vk.com» из мессенджера", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(S.splitSites("youtube.com vk.com\nok.ru;x.ru, y.ru"))),
    ["youtube.com", "vk.com", "ok.ru", "x.ru", "y.ru"]);
});

/* --------------------------- уровень фона: запись и чтение настроек --------- */

function boot(storage = {}) {
  const noop = () => {};
  const store = JSON.parse(JSON.stringify(storage));
  const captured = {};
  const ctx = vm.createContext({
    browser: {
      proxy: { onRequest: { addListener: noop }, onError: { addListener: noop } },
      storage: { local: { get: async () => store, set: async (o) => Object.assign(store, o) } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      alarms: { create: async () => {}, onAlarm: { addListener: noop } },
      tabs: { onRemoved: { addListener: noop }, query: async () => [] },
      runtime: {
        lastError: null,
        // обработчик сообщений запоминаем: так тест дёргает тот же код, что и попап
        onMessage: { addListener: (fn) => { captured.onMessage = fn; } },
        onStartup: { addListener: noop },
        onInstalled: { addListener: noop }, sendMessage: async () => {},
        getPlatformInfo: async () => ({ os: "linux" }),
        connectNative: () => { throw new Error("нет хоста"); },
      },
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    atob, btoa, Blob, Response, TextDecoder, URL, DecompressionStream, Map, Promise, Date,
  });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/vpnparse.js"), "utf8"), ctx, { filename: "vpnparse.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/sites.js"), "utf8"), ctx, { filename: "sites.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, store, send: (msg) => captured.onMessage(msg) };
}

test("saveLists чистит записи и отказывает на мусор, не затирая список", async () => {
  const { ctx, send } = boot();
  await vm.runInContext("ready", ctx);
  await vm.runInContext(`saveSettings({ whitelist: ["keep.example"], blacklist: [] })`, ctx);

  const bad = await send({ cmd: "saveLists", whitelist: ["!!!", "не url"] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /не распознано/);
  const kept = await vm.runInContext("state.settings.whitelist", ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), ["keep.example"], "мусор не должен стирать список");

  const notArray = await send({ cmd: "saveLists", whitelist: "youtube.com" });
  assert.equal(notArray.ok, false);

  const good = await send({ cmd: "saveLists", whitelist: ["  YouTube.com ", "https://vk.com/"] });
  assert.equal(good.ok, true);
  const saved = await vm.runInContext("state.settings.whitelist", ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), ["youtube.com", "vk.com"]);

  // явная очистка списка по-прежнему работает
  const cleared = await send({ cmd: "saveLists", whitelist: [] });
  assert.equal(cleared.ok, true);
  const empty = await vm.runInContext("state.settings.whitelist", ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(empty)), []);
});

test("loadSettings приводит битые списки к массивам и не перетирает явный autoConnect", async () => {
  const { ctx } = boot({
    settings: { enabled: true, settingsVersion: 1, autoConnect: false, whitelist: "youtube.com" },
  });
  await vm.runInContext("ready", ctx);
  const s = await vm.runInContext("state.settings", ctx);
  const plain = JSON.parse(JSON.stringify(s));
  assert.deepEqual(plain.whitelist, [], "строка вместо массива не должна включать режим whitelist");
  assert.equal(plain.autoConnect, false, "явный выбор пользователя не перетираем миграцией");
});
