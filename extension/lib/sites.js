/* Один матчер доменов для фона и попапа.
 *
 * Раньше сопоставление жило в двух местах: background.matchesAny (простое сравнение
 * строк) и popup.normalizeHost (снимал схему, порт, путь, делал punycode). Из-за
 * расхождения карточка «Этот сайт» показывала «идёт через VPN» там, где трафик
 * уходил напрямую. Теперь и решение, и подписи в интерфейсе считает этот файл.
 *
 * Загружается и как background-скрипт (manifest), и в popup.html — до основного кода.
 */
const AwgbvSites = (() => {
  // Домен из чего угодно: «https://vk.com/», «vk.com:8080», «ВК.рф», «//x.y/z».
  function normalizeHost(input) {
    let raw = String(input == null ? "" : input).trim();
    if (!raw || raw === "—") return "";
    raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ""); // схема
    raw = raw.replace(/^\/\//, "");
    raw = raw.split("/")[0].split("?")[0].split("#")[0];
    raw = raw.split("@").pop(); // user@host
    const host = raw.replace(/:\d+$/, "").replace(/\.$/, "").toLowerCase();
    if (!host) return "";
    if (host === "localhost") return host;
    if (/^[\d.]+$/.test(host) || host.includes(":")) return host; // IP как есть
    try {
      // new URL даёт punycode для IDN и нормализует регистр
      return new URL(`http://${host}`).hostname.replace(/\.$/, "");
    } catch (err) {
      return "";
    }
  }

  const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

  function isDomain(host) {
    if (!host) return false;
    if (host === "localhost") return true;
    if (/^[\d.]+$/.test(host)) return true;
    const labels = host.split(".");
    if (labels.length < 2) return false; // «com» накрывал бы целую зону
    return labels.every((l) => LABEL.test(l) || /^xn--[a-z0-9-]+$/.test(l));
  }

  // Запись списка -> канонический вид. «*.example.com» — только поддомены,
  // «example.com» — сам домен и поддомены.
  function normalizeEntry(raw) {
    let text = String(raw == null ? "" : raw).trim().toLowerCase();
    if (!text || text.startsWith("#")) return "";
    let wildcard = false;
    if (text.startsWith("*.")) {
      wildcard = true;
      text = text.slice(2);
    }
    if (text.startsWith(".")) text = text.slice(1);
    const host = normalizeHost(text);
    if (!isDomain(host)) return "";
    return wildcard ? `*.${host}` : host;
  }

  function splitSites(text) {
    return String(text == null ? "" : text)
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function matchesSite(host, entry) {
    const h = normalizeHost(host);
    const e = normalizeEntry(entry);
    if (!h || !e) return false;
    if (e.startsWith("*.")) {
      const base = e.slice(2);
      return h.length > base.length + 1 && h.endsWith(`.${base}`);
    }
    return h === e || h.endsWith(`.${e}`);
  }

  function matchesList(host, list) {
    if (!host || !Array.isArray(list)) return false;
    return list.some((entry) => matchesSite(host, entry));
  }

  // Решение по одному хосту без учёта состояния туннеля и вкладки:
  // «Напрямую» приоритетнее, режим выводится как в Amnezia.
  function classify(host, settings) {
    const s = settings || {};
    const white = Array.isArray(s.whitelist) ? s.whitelist : [];
    const black = Array.isArray(s.blacklist) ? s.blacklist : [];
    const h = normalizeHost(host);
    if (!h) return (white.length ? "direct" : "tunnel"); // см. useTunnelFor: причина ниже
    if (matchesList(h, black)) return "direct";
    if (white.length) return matchesList(h, white) ? "tunnel" : "direct";
    return "tunnel";
  }

  // Чистит список перед записью в настройки: без пустых, дублей и мусора.
  function cleanList(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const raw of list) {
      const e = normalizeEntry(raw);
      if (e && !out.includes(e)) out.push(e);
    }
    return out;
  }

  return { normalizeHost, normalizeEntry, isDomain, splitSites, matchesSite, matchesList, classify, cleanList };
})();

if (typeof globalThis !== "undefined") globalThis.AwgbvSites = AwgbvSites;
