/* Профиль, сохранённый прежней версией, не знает про параметры AmneziaWG 3 (разбор
 * vpn:// в 0.3.8 их не отдавал). Обновление расширения такой профиль не чинило:
 * подключение брало сохранённый объект как есть, и сервер нового Amnezia молча
 * не отвечал — «no handshake on port 443 mtu 1280 (UDP may be blocked)».
 *
 * Теперь профиль пересобирается из сохранённой ссылки перед подключением и при
 * повторном добавлении той же ссылки.
 *
 * Run: node --test extension/tests/profile-refresh.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

const KEY = Buffer.alloc(32, 0x27).toString("base64");
const PRIV = Buffer.alloc(32, 0x11).toString("base64");
const PUB = Buffer.alloc(32, 0x22).toString("base64");
const PSK = Buffer.alloc(32, 0x33).toString("base64");

// vpn:// = base64url( uint32be(len) || zlib(json) )
function makeLink() {
  const last = {
    hostName: "2.56.172.4", port: "31060",
    client_priv_key: PRIV, server_pub_key: PUB, psk_key: PSK,
    client_ip: "10.8.1.8", mtu: "1376", persistent_keep_alive: "25",
    Jc: "6", Jmin: "10", Jmax: "50", S1: "12", S2: "12", S3: "12", S4: "12",
    H1: "1", H2: "2", H3: "3", H4: "4",
    HeaderProtectionKey: KEY, RekeyAfterTime: "100-120", RekeyTimeout: "3-7",
    RejectAfterTime: "150-180", KeepaliveTimeout: "5-15", MaxHandshakeAttempts: "15-20",
    RandomTrailers: "on", DisableCookies: "on",
  };
  const doc = {
    description: "Poland", hostName: "2.56.172.4", defaultContainer: "amnezia-awg2",
    containers: [{ container: "amnezia-awg2", awg: { ...JSON.parse(JSON.stringify(last)), last_config: JSON.stringify(last) } }],
  };
  const raw = Buffer.from(JSON.stringify(doc), "utf8");
  const packed = deflateSync(raw);
  const out = Buffer.alloc(4 + packed.length);
  out.writeUInt32BE(raw.length, 0);
  packed.copy(out, 4);
  return "vpn://" + out.toString("base64url");
}

// Профиль в том виде, в каком его сохранила 0.3.8: без полей AWG 3.
function staleProfile() {
  return {
    name: "Poland", host: "2.56.172.4", port: 31060,
    privateKey: PRIV, peerPublicKey: PUB, presharedKey: PSK, clientIp: "10.8.1.8",
    mtu: 1376, keepalive: 25, dns: ["1.1.1.1", "1.0.0.1"], container: "amnezia-awg2",
    awg: { jc: "6", jmin: "10", jmax: "50", s1: "12", s2: "12", s3: "12", s4: "12",
           h1: "1", h2: "2", h3: "3", h4: "4" },
  };
}

function boot(sent) {
  const listeners = [];
  const port = {
    postMessage(msg) {
      sent.push(JSON.parse(JSON.stringify(msg)));
      const reply = {
        id: msg.id, ok: true,
        status: { running: true, state: "connected", socksHost: "127.0.0.1", socksPort: 1094,
                  endpoint: "2.56.172.4:31060" },
      };
      setTimeout(() => listeners.forEach((l) => l(reply)), 0);
    },
    onMessage: { addListener: (l) => listeners.push(l) },
    onDisconnect: { addListener: () => {} },
    disconnect() {},
  };
  const noop = () => {};
  const store = {};
  const ctx = vm.createContext({
    browser: {
      proxy: { onRequest: { addListener: noop }, onError: { addListener: noop } },
      storage: { local: { get: async () => store, set: async (o) => Object.assign(store, o) } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      alarms: { create: async () => {}, onAlarm: { addListener: noop } },
      tabs: { onRemoved: { addListener: noop }, query: async () => [] },
      runtime: {
        lastError: null,
        onMessage: { addListener: noop }, onStartup: { addListener: noop }, onInstalled: { addListener: noop },
        sendMessage: async () => {},
        getPlatformInfo: async () => ({ os: "linux" }),
        connectNative: () => port,
      },
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    atob, btoa, Blob, Response, TextDecoder, URL, DecompressionStream, Map, Promise, Date, JSON,
  });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/vpnparse.js"), "utf8"), ctx, { filename: "vpnparse.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "lib/sites.js"), "utf8"), ctx, { filename: "sites.js" });
  vm.runInContext(fs.readFileSync(path.join(extDir, "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, store };
}

test("подключение освежает профиль из ссылки: параметры AWG 3 доезжают до помощника", async () => {
  const sent = [];
  const link = makeLink();
  const { ctx, store } = boot(sent);
  await vm.runInContext("ready", ctx);
  await vm.runInContext(`(async () => {
    await saveSettings({
      profiles: [{
        id: "p1", name: "Poland", endpoint: "2.56.172.4:31060",
        clientIp: "10.8.1.8", addedAt: 1, link: ${JSON.stringify(link)},
        profile: ${JSON.stringify(staleProfile())},
      }],
      activeProfileId: "p1",
    });
    return connectOnce();
  })()`, ctx);

  const msg = sent.find((m) => m.cmd === "connect");
  assert.ok(msg, "кадр connect не отправлен");
  assert.equal(msg.profile.awg.headerProtectionKey, KEY, "HeaderProtectionKey не доехал");
  assert.equal(msg.profile.awg.rekeyAfterTime, "100-120");
  assert.equal(msg.profile.awg.randomTrailers, "on");
  assert.equal(msg.profile.port, 31060);

  // и сохранённый профиль вылечен, чтобы не чинить его каждый раз заново
  const saved = JSON.parse(JSON.stringify(store));
  const prof = Object.values(saved).find((v) => v && v.profiles);
  assert.equal(prof.profiles[0].profile.awg.headerProtectionKey, KEY);
});

test("повторное добавление той же ссылки обновляет профиль, а не возвращает старый", async () => {
  const sent = [];
  const link = makeLink();
  const { ctx, store } = boot(sent);
  await vm.runInContext("ready", ctx);
  const res = await vm.runInContext(`(async () => {
    await saveSettings({
      profiles: [{
        id: "p1", name: "Poland", endpoint: "2.56.172.4:31060",
        clientIp: "10.8.1.8", addedAt: 1, link: ${JSON.stringify(link)},
        profile: ${JSON.stringify(staleProfile())},
      }],
      activeProfileId: "p1",
    });
    return addProfile(${JSON.stringify(link)});
  })()`, ctx);

  assert.equal(res.duplicate, true);
  assert.equal(res.refreshed, true);
  const saved = JSON.parse(JSON.stringify(store));
  const prof = Object.values(saved).find((v) => v && v.profiles);
  assert.equal(prof.profiles[0].profile.awg.headerProtectionKey, KEY);
  assert.equal(prof.profiles.length, 1, "второй профиль не должен появиться");
});

test("профиль без ссылки работает как раньше (ничего не ломаем)", async () => {
  const sent = [];
  const { ctx } = boot(sent);
  await vm.runInContext("ready", ctx);
  await vm.runInContext(`(async () => {
    await saveSettings({
      profiles: [{ id: "p2", name: "Старый", endpoint: "203.0.113.10:51820",
                   profile: { host: "203.0.113.10", port: 51820, privateKey: ${JSON.stringify(PRIV)},
                              peerPublicKey: ${JSON.stringify(PUB)}, clientIp: "10.0.0.2",
                              awg: { jc: "4" } } }],
      activeProfileId: "p2",
    });
    return connectOnce();
  })()`, ctx);
  const msg = sent.find((m) => m.cmd === "connect");
  assert.ok(msg);
  assert.equal(msg.profile.host, "203.0.113.10");
  assert.equal(msg.profile.awg.jc, "4");
});
