/* Amnezia Browser VPN — интерфейс попапа.
 *
 * Один экран-приложение: четыре раздела (Главная / Серверы / Сайты / Настройки),
 * нижняя навигация, палитра из AmneziaStyle.qml.
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let state = null;
let currentTabId = null;
let currentHost = "";
let activeList = "whitelist"; // какой список открыт на экране «Сайты»
let currentScreen = "home";
// Сообщение об отказе в доступе к сайтам: живёт в попапе, потому что render()
// перерисовывает алерт из состояния фона каждые 4 с.
let permissionNotice = "";

/* ------------------------------------------------------------- утилиты */

// Строки интерфейса берутся из _locales; русский текст в разметке остаётся
// запасным вариантом и единственным там, где browser.i18n нет (тесты).
function msg(key, fallback) {
  try {
    const value = browser.i18n && browser.i18n.getMessage && browser.i18n.getMessage(key);
    return value || fallback;
  } catch (err) {
    return fallback;
  }
}

function applyI18n() {
  if (!browser.i18n || !browser.i18n.getMessage) return;
  try {
    const lang = browser.i18n.getUILanguage && browser.i18n.getUILanguage();
    if (lang && document.documentElement) document.documentElement.lang = lang;
  } catch (err) {
    /* язык интерфейса — не критично */
  }
  for (const node of $$("[data-i18n]")) {
    const text = msg(node.getAttribute("data-i18n"), "");
    if (text) node.textContent = text;
  }
}

// Разрешение на доступ к сайтам спрашиваем ТОЛЬКО из обработчика клика: Firefox
// принимает permissions.request лишь по жесту пользователя. Без него proxy.onRequest
// не регистрируется, и туннель ничего бы не проксировал.
const PROXY_ORIGINS = { origins: ["<all_urls>"] };

async function ensureSiteAccess() {
  if (!browser.permissions || !browser.permissions.request) return true;
  try {
    if (await browser.permissions.contains(PROXY_ORIGINS)) return true;
    return !!(await browser.permissions.request(PROXY_ORIGINS));
  } catch (err) {
    return false;
  }
}

function fmtBytes(n) {
  if (!n) return "0 Б";
  const units = ["Б", "КБ", "МБ", "ГБ"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function fmtUptime(sec) {
  if (!sec) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}ч ${m}м` : m ? `${m}м ${s}с` : `${s}с`;
}

function fmtAgo(unix) {
  if (!unix) return "не было";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - unix));
  if (diff < 60) return `${diff} с назад`;
  if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
  return `${Math.floor(diff / 3600)} ч назад`;
}

async function send(cmd, extra = {}) {
  try {
    // Фон может зависнуть на длинной операции: без своего таймаута попап ждал вечно
    // и выглядел «мёртвым» (ровно то, что человек увидел на кнопках перезапуска).
    const reply = await Promise.race([
      browser.runtime.sendMessage({ cmd, ...extra }),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: "фон не отвечает (таймаут 25 с)" }), 25000)),
    ]);
    return reply;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/* --------------------------------------------------------- состояние UI */

function tunnelBadge(t) {
  if (!t || !t.running) return { text: "отключено", cls: "" };
  if (t.state === "connected") return { text: "подключено", cls: "ok" };
  if (t.state === "connecting") return { text: "подключение…", cls: "warn" };
  if (t.state === "error") return { text: "ошибка", cls: "err" };
  return { text: t.state || "—", cls: "" };
}

function effectiveMode(s) {
  return (s.whitelist && s.whitelist.length) ? "whitelist" : "blacklist";
}

/* ------------------------------------------------------------- рендер */

function renderTop() {
  const s = state;
  const badge = $("#topBadge");
  const b = tunnelBadge(s.tunnel);
  badge.className = "badge " + b.cls;
  badge.textContent = s.enabled ? b.text : "выкл";
}

function renderHome() {
  const s = state;
  const t = s.tunnel || {};
  const connected = s.enabled && t.state === "connected";
  // две версии знака: цветная (активно) и серая (покой), см. icons/hero-on|off.png
  $("#heroImg").src = connected ? "icons/hero-on.png" : "icons/hero-off.png";
  const btn = $("#heroBtn");
  btn.className = "hero-btn";
  if (s.enabled && t.state === "connected") btn.classList.add("on");
  else if (s.enabled && t.state === "connecting") btn.classList.add("busy");
  else if (t.state === "error" || (s.enabled && !t.running)) btn.classList.add("error");

  const label = $("#heroLabel");
  if (!s.enabled) {
    label.textContent = msg("heroDisconnected", "Отключено");
  } else if (t.state === "connected") {
    label.textContent = msg("heroProtected", "Защищено");
  } else if (t.state === "connecting") {
    label.textContent = msg("heroConnecting", "Подключение…");
  } else if (t.state === "error") {
    label.textContent = msg("heroError", "Ошибка");
  } else {
    label.textContent = msg("heroNotConnected", "Не подключено");
  }

  const hasProfile = !!(s.profiles && s.profiles.length);
  // круг без подписи не читается как кнопка: на первом запуске даём обычную кнопку
  const firstKey = $("#btnFirstKey");
  if (firstKey) firstKey.hidden = hasProfile;
  const sub = $("#heroSub");
  if (!hasProfile) {
    // «нажмите, чтобы подключиться» без профиля — обещание, которого не будет
    sub.textContent = msg("heroSubNoProfile", "профиля нет — добавьте ключ на вкладке «Серверы»");
  } else if (t.state === "connecting") {
    // пока хелпер перебирает порт и MTU, socksPort ещё 0 — сказать «не отвечает» значит
    // показывать ошибку на каждом подключении
    sub.textContent = msg("heroSubToggling", "перебираю порт и MTU…");
  } else if (s.enabled && t.socksPort) sub.textContent = `SOCKS5 127.0.0.1:${t.socksPort}`;
  else if (s.enabled) sub.textContent = msg("heroSubHelperDown", "помощник не отвечает");
  else sub.textContent = msg("heroSubClick", "нажмите, чтобы подключиться");

  $("#statRx").textContent = t.running ? fmtBytes(t.rxBytes) : "—";
  $("#statTx").textContent = t.running ? fmtBytes(t.txBytes) : "—";
  $("#statUp").textContent = t.running ? fmtUptime(t.uptimeSec) : "—";

  const line = $("#serverLine");
  const meta = $("#serverMeta");
  if (s.activeProfile) {
    line.textContent = s.activeProfile.name || s.activeProfile.endpoint;
    const bits = [s.activeProfile.endpoint];
    if (t.lastHandshakeUnix) bits.push("handshake " + fmtAgo(t.lastHandshakeUnix));
    else if (t.running) bits.push("handshake: не было");
    meta.textContent = bits.join(" · ");
  } else {
    line.textContent = "не выбран";
    meta.textContent = "добавьте ключ vpn:// на вкладке «Серверы»";
  }
  $("#btnReconnect").disabled = !s.activeProfile;
  // «переподключиться» без сервера только путает: нечего переподключать
  $("#btnReconnect").classList.toggle("hidden", !s.activeProfile);

  // алерт: отдельно «хелпер не установлен» (это не ошибка, а первый запуск)
  const alertBox = $("#alertBox");
  const alertText = $("#alertText");
  const installBtn = $("#alertInstall");
  if (s.helperMissing) {
    alertText.textContent = "Помощник не установлен — без него туннель не поднять.";
    installBtn.classList.remove("hidden");
    alertBox.classList.remove("hidden");
  } else if (s.lastError) {
    alertText.textContent = s.lastError;
    installBtn.classList.add("hidden");
    alertBox.classList.remove("hidden");
  } else if (permissionNotice) {
    alertText.textContent = permissionNotice;
    installBtn.classList.add("hidden");
    alertBox.classList.remove("hidden");
  } else if (!s.profiles.length) {
    alertText.textContent = "Профиля нет: на вкладке «Серверы» вставьте ссылку vpn:// и нажмите «Добавить профиль».";
    installBtn.classList.add("hidden");
    alertBox.classList.remove("hidden");
  } else {
    alertBox.classList.add("hidden");
  }

  // «этот сайт»
  // Список правил считает lib/sites.js — тот же матчер, что и в фоне. Иначе карточка
  // утверждает «идёт через VPN», а трафик уходит напрямую (или наоборот).
  $("#siteHost").textContent = currentHost || "—";
  $("siteHint").textContent = currentHost
    ? (() => {
        if (AwgbvSites.matchesList(currentHost, s.blacklist)) return "сайт в списке «Напрямую»";
        if (AwgbvSites.matchesList(currentHost, s.whitelist)) return "сайт в списке «Через VPN»";
        return AwgbvSites.classify(currentHost, s) === "tunnel"
          ? "по общим правилам: этот сайт идёт через VPN"
          : "по общим правилам: этот сайт идёт напрямую";
      })()
    : "эта страница не подходит для правила";
}

function renderServers() {
  const first = $("#firstSteps");
  if (first) first.classList.toggle("hidden", !!(state.profiles || []).length);
  const s = state;
  const box = $("#serverList");
  box.innerHTML = "";
  if (!s.profiles.length) {
    box.appendChild(el("p", "hint", "Пока ни одного подключения."));
    return;
  }
  for (const p of s.profiles) {
    const card = el("div", "server" + (p.id === s.activeProfileId ? " selected" : ""));
    card.appendChild(el("div", "dot"));
    const body = el("div", "body");
    // Обрезка многоточием остаётся визуальной, но полное значение должно быть доступно:
    // по «Очень длинное имя сервера дл…» нельзя понять, к какому серверу ты подключён.
    const nameEl = el("div", "name", p.name || p.endpoint);
    nameEl.title = p.name || p.endpoint;
    body.appendChild(nameEl);
    const metaBits = [p.endpoint, p.clientIp, p.container].filter(Boolean);
    const metaEl = el("div", "meta", metaBits.join(" · "));
    metaEl.title = metaBits.join(" · ");
    body.appendChild(metaEl);
    card.appendChild(body);
    if (p.id === s.activeProfileId) card.appendChild(el("span", "badge accent", "активен"));
    const del = el("button", "icon-btn", "×");
    del.title = "Удалить профиль";
    del.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (!confirm(`Удалить профиль «${p.name || p.endpoint}»?`)) return;
      await send("removeProfile", { id: p.id });
      await refresh();
    });
    card.appendChild(del);
    card.addEventListener("click", async () => {
      if (p.id === state.activeProfileId) return;
      await send("selectProfile", { id: p.id });
      await refresh();
    });
    box.appendChild(card);
  }
}

// Сообщение о добавлении сайта живёт несколько секунд: опрос перерисовывает
// экран каждые 4 с, и без этого подсказка исчезала раньше, чем её прочли.
let sitesMsg = "";
let sitesMsgAt = 0;
let sitesMsgKind = "";

function siteMsg(text, kind) {
  sitesMsg = text;
  sitesMsgKind = kind || "";
  sitesMsgAt = Date.now();
  const box = $("#sitesHint");
  if (box) {
    box.textContent = text;
    box.className = "hint" + (kind ? " " + kind : "");
  }
}

function renderSites() {
  const s = state;
  const list = activeList === "whitelist" ? s.whitelist : s.blacklist;

  $("#cntWl").textContent = s.whitelist.length;
  $("#cntBl").textContent = s.blacklist.length;
  for (const b of $$("#sitesTabs button")) {
    b.classList.toggle("active", b.dataset.list === activeList);
  }

  const mode = effectiveMode(s);
  const badge = $("#modeBadge");
  badge.textContent = mode === "whitelist"
    ? "сейчас: только сайты из списка"
    : "сейчас: весь трафик через VPN";
  badge.className = "badge " + (mode === "whitelist" ? "accent" : "");

  if (sitesMsg && Date.now() - sitesMsgAt < 6000) {
    $("#sitesHint").textContent = sitesMsg;
    $("#sitesHint").className = "hint" + (sitesMsgKind ? " " + sitesMsgKind : "");
  } else {
    // подсказка обязана совпадать с бейджем режима: раньше «режим: всё кроме списка»
    // стоял рядом с «только сайты из этого списка пойдут через VPN» — два
    // взаимоисключающих утверждения на одном экране
    const wlEmpty = !(s.whitelist || []).length;
    if (activeList === "whitelist") {
      $("#sitesHint").textContent = wlEmpty
        ? "Список пуст, поэтому через VPN идёт весь трафик. Добавьте сайты сюда — и через VPN пойдут только они."
        : "Через VPN идут только сайты из этого списка.";
    } else {
      $("#sitesHint").textContent = (s.blacklist || []).length
        ? "Эти сайты всегда идут напрямую, мимо туннеля — даже если попали в список «Через VPN»."
        : "Здесь сайты, которые всегда идут напрямую, мимо туннеля. Пока пусто — таких сайтов нет.";
    }
    $("#sitesHint").className = "hint";
  }

  const box = $("#sitesList");
  box.innerHTML = "";
  if (!list.length) {
    box.appendChild(el("p", "hint", "Список пуст."));
  } else {
    for (const host of list) {
      const item = el("div", "list-item");
      const hostEl = el("span", "host mono", host);
      hostEl.title = host;
      item.appendChild(hostEl);
      const del = el("button", "icon-btn", "×");
      del.title = "Удалить";
      del.addEventListener("click", async () => {
        const next = list.filter((h) => h !== host);
        await send("saveLists", activeList === "whitelist" ? { whitelist: next } : { blacklist: next });
        await refresh();
      });
      item.appendChild(del);
      box.appendChild(item);
    }
  }
}

// Переключатель нельзя перерисовывать, пока пользователь только что его нажал:
// попап обновляет состояние каждые 4 секунды, и «откат» выглядел как поломка
// ползунка — нажал ВЫКЛ, а он вернулся в ВКЛ.
const justTouched = new Map();

function setSwitch(el, value) {
  const at = justTouched.get(el.id) || 0;
  if (Date.now() - at < 2500) return; // не затираем только что сделанный выбор
  el.checked = value;
}

// Переключатели сохраняются сразу при клике: отдельная кнопка «Сохранить»
// для них не нужна и только путала.
function bindSwitch(el, key) {
  el.addEventListener("change", async () => {
    justTouched.set(el.id, Date.now());
    const res = await send("savePrefs", { [key]: el.checked });
    if (!res || !res.ok) {
      el.checked = !el.checked; // откат: сохранить не удалось
      $("#prefsHint").textContent = "не сохранено: " + ((res && res.error) || "нет ответа");
      return;
    }
    $("#prefsHint").textContent = "";
    if (res.state) {
      state = res.state;
      renderTop();
      renderHome();
      // карточку настроек тоже перерисовываем: так видно, что сохранилось именно
      // то, что человек выбрал, а не то, что попап нарисовал раньше
      renderSettings();
    }
  });
}

function renderSettings() {
  const s = state;
  const t = s.tunnel || {};
  setSwitch($("#autoConnect"), !!s.autoConnect);
  setSwitch($("#mtuAuto"), s.mtuAuto !== false);
  // Поле порта не трогаем, пока в нём курсор: попап перерисовывается каждые 4 с,
  // и введённое значение затиралось на глазах (то же, что было с переключателями).
  const portInput = $("#listenPort");
  if (document.activeElement !== portInput) portInput.value = s.listenPort || 0;
  const installBtn = $("#btnInstall");
  if (installBtn) {
    installBtn.textContent = s.helperMissing ? "Установить помощника" : "Переустановить помощника";
  }
  $("#helperMissingHint").textContent = s.helperMissing
    ? "Помощник не найден. Кнопка «Установить помощник» проведёт по шагам: скачать, открыть, запустить."
    : "";
  $("#hState").textContent = s.helperMissing
    ? "не установлен"
    : (t.running ? (t.state || "—") : "остановлен");
  $("#hVersion").textContent = s.helperVersion || "—";
  $("#hSocks").textContent = t.socksPort ? `127.0.0.1:${t.socksPort}` : "—";
  $("#hMtu").textContent = t.mtu
    ? `${t.mtu}${t.mtuAuto ? " (подобран под сеть)" : " (из профиля)"}${t.relay ? ", через релей" : ""}`
    : "—";
  const att = s.lastAttempt;
  $("#hAttempt").textContent = !att
    ? "—"
    : (att.ok ? "успешно, " : "ошибка, ") + fmtAgo(Math.floor(att.at / 1000))
      + (att.ok ? "" : " · " + (att.error || "без описания"));
  $("#hLogPath").textContent = logPathFor(s.platformOs);
  $("#xVersion").textContent = browser.runtime.getManifest().version;
  renderUpdates();
}

// Единая строка статуса версии: «0.3.7 · актуально», «0.3.6 → 0.3.7» или
// честное «не удалось проверить». Зелёного «всё хорошо» без данных не бывает.
function versionCell(el, part) {
  if (!part) {
    el.textContent = "—";
    el.className = "";
    return;
  }
  if (part.missing) {
    el.textContent = "не установлен";
    el.className = "warn";
    return;
  }
  if (part.unknown) {
    el.textContent = part.current ? `${part.current} · не удалось проверить` : "не удалось проверить";
    el.className = "warn";
    return;
  }
  if (part.outdated) {
    el.textContent = `${part.current || "?"} → ${part.latest}`;
    el.className = "warn";
    return;
  }
  el.textContent = `${part.current} · актуально`;
  el.className = "";
}

// Показываем только путь той системы, где стоит расширение: чужие пути — шум.
function logPathFor(platformOs) {
  const win = platformOs === "win";
  return win
    ? "%LOCALAPPDATA%\\AwgBrowserVpn\\helper.log"
    : "~/.local/state/awgbv/helper.log";
}

function renderUpdates() {
  const u = state && state.updates;
  const addonEl = $("#updAddon");
  const helperEl = $("#updHelper");
  const hint = $("#updHint");
  const dl = $("#btnDownloadAddon");
  const upd = $("#btnUpdateHelper");
  if (upd) {
    // пока проверки версий не было, u === null: без защиты рендер падал на первом
    // же вызове и «Настройки» не обновлялись до конца сессии
    const helperPart = u && u.helper;
    upd.hidden = !(helperPart && (helperPart.outdated || helperPart.missing));
    upd.disabled = !!(state && state.updatingHelper);
    upd.textContent = state && state.updatingHelper ? "Обновляю…" : "Обновить помощника";
  }
  if (!u) {
    addonEl.textContent = "не проверялось";
    addonEl.className = "";
    helperEl.textContent = state && state.helperVersion ? `${state.helperVersion} · не проверялось` : "—";
    helperEl.className = "";
    hint.textContent = "Проверка идёт через помощника: отдельного доступа к сети расширению не нужно.";
    dl.hidden = true;
    return;
  }
  versionCell(addonEl, u.addon);
  versionCell(helperEl, u.helper);

  const lines = [];
  if (u.error) lines.push(`Проверить не удалось: ${u.error}.`);
  if (u.helper && u.helper.missing && !u.error) lines.push("Помощник не установлен — сравнивать нечего.");
  if (u.addon && u.addon.outdated) lines.push("Аддон старее релиза: обновите .xpi из релиза.");
  if (u.helper && u.helper.outdated) lines.push("Помощник старее релиза — нажмите «Обновить помощника»: туннель перезапустится сам.");
  const last = state && state.lastHelperUpdate;
  if (last) {
    lines.length = 0;
    lines.push(last.ok
      ? `Помощник обновлён${last.from ? ` с ${last.from}` : ""} до ${last.to}, туннель перезапущен.`
      : `Обновить помощника не удалось: ${last.error || "неизвестная ошибка"}.`);
  }
  if (!lines.length) lines.push("Всё актуально.");
  hint.textContent = lines.join(" ");
  dl.hidden = !(u.addon && u.addon.outdated && u.pageUrl);
}

// Подсказки: серый .hint — это справка, ошибки и предупреждения красятся.
function setHint(selector, text, kind) {
  const node = $(selector);
  if (!node) return;
  if (node.textContent !== text) node.textContent = text;
  node.classList.toggle("err", kind === "err");
  node.classList.toggle("warn", kind === "warn");
}

function render() {
  if (!state) return;
  // Один упавший экран не должен замораживать весь попап: было так, что исключение
  // в renderHome оставляло «перезапуск помощника…» навсегда, а «Проверить» молчала.
  // Теперь каждый блок рисуется отдельно, а причина видна в консоли расширения.
  for (const part of [renderTop, renderHome, renderServers, renderSites, renderSettings]) {
    try {
      part();
    } catch (err) {
      console.error("awgbv: экран не отрисован", part.name, err);
      const hint = $("#helperMissingHint");
      if (hint && part === renderSettings) hint.textContent = "ошибка отрисовки: " + (err && err.message ? err.message : err);
    }
  }
}

async function refresh() {
  const res = await send("refresh");
  if (res && res.state) {
    state = res.state;
    render();
  }
}

/* ------------------------------------------------------------ навигация */

function showScreen(name) {
  currentScreen = name;
  for (const section of $$(".screen")) {
    section.classList.toggle("active", section.id === `screen-${name}`);
  }
  for (const btn of $$("#tabbar button")) {
    btn.classList.toggle("active", btn.dataset.screen === name);
  }
  $("#screens").scrollTop = 0;
}

for (const btn of $$("#tabbar button")) {
  btn.addEventListener("click", () => showScreen(btn.dataset.screen));
}

/* --------------------------------------------------------------- Главная */

$("#btnFirstKey").addEventListener("click", () => {
  showScreen("servers");
  const box = $("#newLink");
  if (box) {
    box.focus();
    box.scrollIntoView({ block: "center" });
  }
});

$("#heroBtn").addEventListener("click", async () => {
  if (!(state.profiles || []).length) {
    showScreen("servers");
    const box = $("#newLink");
    if (box) {
      box.focus();
      box.scrollIntoView({ block: "center" });
    }
    setHint("#addHint", "вставьте сюда ключ vpn:// — он начинается с vpn://", "warn");
    return;
  }
  const turningOn = !state.enabled;
  if (turningOn && !(await ensureSiteAccess())) {
    permissionNotice = msg(
      "permissionDenied",
      "Без доступа к сайтам браузер не может направлять трафик через VPN. Разрешите доступ и нажмите кнопку ещё раз."
    );
    render();
    return;
  }
  permissionNotice = "";
  const res = await send("setEnabled", { value: turningOn });
  if (res && res.ok === false && res.error) {
    // Пишем в текстовый узел: textContent на контейнере сносил <span id=alertText> и
    // кнопку установки, после чего следующий render() падал на null и попап замирал.
    const text = $("#alertText");
    if (text) text.textContent = res.error;
    else $("#alertBox").textContent = res.error;
    const install = $("#alertInstall");
    if (install) install.classList.add("hidden");
    $("#alertBox").classList.remove("hidden");
  }
  await refresh();
});

$("#btnReconnect").addEventListener("click", async () => {
  if (!(await ensureSiteAccess())) {
    permissionNotice = msg(
      "permissionDenied",
      "Без доступа к сайтам браузер не может направлять трафик через VPN. Разрешите доступ и нажмите кнопку ещё раз."
    );
    render();
    return;
  }
  permissionNotice = "";
  await send("disconnect");
  await send("setEnabled", { value: true });
  await refresh();
});

for (const btn of $$("#siteSwitch button")) {
  btn.addEventListener("click", async () => {
    if (!currentTabId) return;
    await send("tabOverride", { tabId: currentTabId, value: btn.dataset.value });
    for (const b of $$("#siteSwitch button")) b.classList.toggle("active", b === btn);
  });
}

/* --------------------------------------------------------------- Серверы */

$("#btnAddProfile").addEventListener("click", async () => {
  const link = $("#newLink").value.trim();
  if (!link) {
    // молчаливая кнопка читается как сломанная
    setHint("#addHint", "вставьте ссылку vpn:// — она начинается с vpn://", "warn");
    $("#newLink").focus();
    return;
  }
  setHint("#addHint", "разбираю…");
  const res = await send("addProfile", { link });
  if (res && res.ok) {
    setHint("#addHint", res.duplicate ? "такой ключ уже добавлен" : "добавлено");
    $("#newLink").value = "";
    await refresh();
    showScreen("servers");
  } else {
    setHint("#addHint", "ошибка: " + ((res && res.error) || "?"), "err");
  }
});

/* ----------------------------------------------------------------- Сайты */

for (const btn of $$("#sitesTabs button")) {
  btn.addEventListener("click", () => {
    activeList = btn.dataset.list;
    $("#sitesBulk").value = "";
    renderSites();
  });
}

// Приводит введённый адрес к домену. Возвращает "" если это не похоже на сайт:
// люди вставляют «https://youtube.com/watch?v=…», «YOUTUBE.COM», «*.example.com»,
// «яндекс.рф», а иногда просто текст («два через запятую»), и молча сохранять
// такой текст в список — значит обещать фильтрацию, которой не будет.
// Реализация — в lib/sites.js, чтобы попап и фон считали одинаково: раньше здесь
// снимались схема/порт/путь и делался punycode, а фон сравнивал строки как есть,
// и карточка «Этот сайт» врала о маршруте.
function normalizeHost(raw) {
  return AwgbvSites.normalizeEntry(raw);
}

// Пользователь часто вставляет несколько адресов сразу: «youtube.com, vk.com»,
// «youtube.com vk.com» или списком из мессенджера.
function splitSites(raw) {
  return AwgbvSites.splitSites(raw);
}

async function addSite(raw) {
  const parts = splitSites(raw);
  if (!parts.length) return false;
  if (parts.length > 1) {
    let added = 0;
    const rejected = [];
    for (const part of parts) {
      if (await addOneSite(part)) added += 1;
      else if (!normalizeHost(part)) rejected.push(part);
    }
    if (rejected.length) {
      siteMsg("не похоже на адрес сайта: " + rejected.join(", "), "err");
    } else if (added) {
      siteMsg(`добавлено сайтов: ${added}`);
    }
    return added > 0;
  }
  return addOneSite(parts[0]);
}

async function addOneSite(raw) {
  const host = normalizeHost(raw);
  if (!host) {
    siteMsg(`«${String(raw || "").trim()}» не похоже на адрес сайта — нужен домен вида example.com`, "err");
    return false;
  }
  const s = state;
  const other = activeList === "whitelist" ? s.blacklist : s.whitelist;
  // Правило в противоположном списке могло быть ШИРЕ (youtube.com против www.youtube.com):
  // сравниваем матчером, а не строкой, иначе обе записи остаются и «Напрямую» побеждает.
  const clashing = other.filter((entry) => AwgbvSites.matchesSite(host, entry));
  if (clashing.length) {
    await send("saveLists", activeList === "whitelist"
      ? { blacklist: other.filter((entry) => !clashing.includes(entry)) }
      : { whitelist: other.filter((entry) => !clashing.includes(entry)) });
    await refresh();
    siteMsg(`убрано из противоположного списка: ${clashing.join(", ")}`);
  }
  const list = activeList === "whitelist" ? state.whitelist : state.blacklist;
  if (AwgbvSites.matchesList(host, list)) {
    const covers = list.find((entry) => AwgbvSites.matchesSite(host, entry));
    if (covers && covers !== host) siteMsg(`уже покрыто правилом ${covers}`);
    return false;
  }
  const next = [...list, host];
  await send("saveLists", activeList === "whitelist" ? { whitelist: next } : { blacklist: next });
  await refresh();
  return true;
}

$("#btnAddSite").addEventListener("click", async () => {
  const input = $("#siteInput");
  if (!input.value.trim()) {
    siteMsg("введите домен, например example.com", "err");
    input.focus();
    return;
  }
  const ok = await addSite(input.value);
  if (ok) input.value = "";
  input.focus();
});

$("#siteInput").addEventListener("keydown", async (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    const input = $("#siteInput");
    const ok = await addSite(input.value);
    if (ok) input.value = "";
  }
});

$("#btnSaveBulk").addEventListener("click", async () => {
  // Делим и по пробелам: «youtube.com vk.com» из мессенджера — обычный ввод.
  const hosts = splitSites($("#sitesBulk").value).map(normalizeHost).filter(Boolean);
  const uniq = Array.from(new Set(hosts));
  if (!uniq.length) {
    // раньше пустой результат уходил в saveLists и стирал сохранённый список
    $("#bulkHint").textContent = "ни одного адреса не распознано — список не изменён";
    return;
  }
  const res = await send("saveLists", activeList === "whitelist" ? { whitelist: uniq } : { blacklist: uniq });
  if (res && res.ok === false) {
    $("#bulkHint").textContent = "не сохранено: " + (res.error || "неизвестная причина");
    return;
  }
  $("#bulkHint").textContent = `сохранено: ${uniq.length}`;
  $("#sitesBulk").value = "";
  await refresh();
});

$("#btnClearList").addEventListener("click", async () => {
  if (!confirm("Очистить этот список?")) return;
  await send("saveLists", activeList === "whitelist" ? { whitelist: [] } : { blacklist: [] });
  await refresh();
});

/* ------------------------------------------------------------- Настройки */

bindSwitch($("#autoConnect"), "autoConnect");
bindSwitch($("#mtuAuto"), "mtuAuto");

// Кнопка осталась для поля порта: переключатели сохраняются сами.
$("#btnSavePrefs").addEventListener("click", async () => {
  const res = await send("savePrefs", { listenPort: Number($("#listenPort").value) || 0 });
  $("#prefsHint").textContent = res && res.ok ? "сохранено" : "ошибка: " + ((res && res.error) || "?");
  await refresh();
});

// ВАЖНО: обработчик у этой кнопки ровно один. Второй (старый «disconnect + setEnabled»)
// жил здесь же и срабатывал вместе с этим: туннель рвался, демон перезапускался, и
// повторное подключение отменялось как «уже идёт» — снаружи это выглядело как
// «кнопка Перезапустить не работает».
$("#btnRestart").addEventListener("click", async () => {
  const btn = $("#btnRestart");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Перезапускаю…";
  $("#hState").textContent = "перезапуск помощника…";
  try {
    const res = await send("restartHelper");
    if (res && res.state) {
      state = res.state;
      render();
    }
    if (res && !res.ok) {
      // причина важнее факта: «не перезапустился» без причины человеку ничего не даёт
      $("#hAttempt").textContent = res.error || "не удалось перезапустить помощник";
    }
  } catch (err) {
    $("#hAttempt").textContent = "перезапуск не удался: " + ((err && err.message) || err);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
    // даже если фон не ответил, экран обязан вернуться к реальному состоянию,
    // а не остаться с подписью «перезапуск помощника…»
    await refresh().catch(() => {});
  }
});

$("#btnQuit").addEventListener("click", async () => {
  if (!confirm("Остановить помощника? Туннель закроется, расширение останется.")) return;
  await send("quitHelper");
  await refresh();
});

/* -------------------------------------------------------------- запуск */

/* --------------------------------------------- мастер установки помощника */

let guide = null;

function renderInstallSheet() {
  const g = state && state.platformOs ? installGuide(state.platformOs) : installGuide("");
  guide = g;

  $("#installIntro").textContent = g.intro;
  const box = $("#installSteps");
  box.innerHTML = "";
  for (const step of g.steps) {
    const li = document.createElement("li");
    li.appendChild(el("span", "step-title", step.title));
    li.appendChild(document.createTextNode(step.body));
    if (step.command) li.appendChild(el("code", null, step.command));
    box.appendChild(li);
  }

  const fb = $("#installFallback");
  fb.textContent = "";
  if (g.fallback && g.fallback.label) {
    fb.appendChild(document.createTextNode(g.fallback.label));
    if (g.command) {
      fb.appendChild(document.createElement("br"));
      fb.appendChild(el("code", null, g.command));
    }
  }

  $("#installDownload").classList.toggle("hidden", !g.files.length);
  $("#installDownload").textContent = g.files.length === 1
    ? "Скачать установщик"
    : `Скачать установщик (${g.files.length} файла)`;
  $("#installCopy").classList.toggle("hidden", !g.command);
  $("#installStatus").textContent = "";
}

function openInstallSheet() {
  if (!state) return;
  renderInstallSheet();
  $("#installSheet").classList.remove("hidden");
}

function closeInstallSheet() {
  $("#installSheet").classList.add("hidden");
}

$("#installClose").addEventListener("click", closeInstallSheet);
$("#installSheet").addEventListener("click", (ev) => {
  if (ev.target === $("#installSheet")) closeInstallSheet();
});

$("#installDownload").addEventListener("click", async () => {
  const box = $("#installStatus");
  if (!guide || !guide.downloadUrls.length) return;
  box.textContent = "скачиваю…";
  try {
    for (const url of guide.downloadUrls) {
      await browser.downloads.download({ url, saveAs: false });
    }
    box.textContent = `${guide.files.length} файл(а) в «Загрузках»`;
  } catch (err) {
    box.textContent = "не удалось скачать: " + ((err && err.message) || err);
  }
});

$("#installCopy").addEventListener("click", async () => {
  const box = $("#installStatus");
  if (!guide || !guide.command) return;
  try {
    await navigator.clipboard.writeText(guide.command);
    box.textContent = "команда скопирована";
  } catch (err) {
    box.textContent = "скопируйте вручную: " + guide.command;
  }
});

$("#installRecheck").addEventListener("click", async () => {
  const box = $("#installStatus");
  box.textContent = "проверяю…";
  const res = await send("recheck");
  if (res && res.state) {
    state = res.state;
    render();
  }
  if (state && !state.helperMissing) {
    box.textContent = "помощник найден";
    setTimeout(closeInstallSheet, 700);
    if (state.enabled && !state.tunnel.running) await send("connect");
    await refresh();
  } else {
    box.textContent = "пока не найден — проверьте, что установщик отработал, и перезапустите Firefox";
  }
});

$("#alertInstall").addEventListener("click", openInstallSheet);
$("#btnInstall").addEventListener("click", openInstallSheet);

$("#btnCheckUpdates").addEventListener("click", async () => {
  const btn = $("#btnCheckUpdates");
  btn.disabled = true;
  btn.textContent = "Проверяю…";
  try {
    const res = await send("checkVersions", { force: true });
    if (res && res.state) {
      state = res.state;
      render();
    }
    if (res && !res.ok) {
      $("#updHint").textContent = "Проверить не удалось: " + (res.error || "нет ответа");
    } else if (state.helperMissing) {
      // без помощника проверять нечего — раньше кнопка просто молчала
      $("#updHint").textContent = "Проверка версий идёт через помощника: сначала установите его.";
    } else if (state.updates && !state.updates.checked) {
      $("#updHint").textContent = "Проверить не удалось: " + (state.updates.error || "нет ответа помощника");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Проверить";
  }
});

$("#btnUpdateHelper").addEventListener("click", async () => {
  const btn = $("#btnUpdateHelper");
  btn.disabled = true;
  btn.textContent = "Обновляю…";
  $("#updHint").textContent = "Скачиваю и проверяю нового помощника…";
  try {
    const res = await send("updateHelper");
    if (res && res.state) {
      state = res.state;
      render();
    }
    if (res && !res.ok) {
      $("#updHint").textContent = "Обновить не удалось: " + (res.error || "нет ответа");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Обновить помощника";
  }
});

$("#btnDownloadAddon").addEventListener("click", () => {
  const u = state && state.updates;
  const url = (u && u.pageUrl) || "https://github.com/0xONI-R/amnezia-browser-vpn/releases/latest";
  browser.tabs.create({ url });
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "state" && msg.payload) {
    state = msg.payload;
    render();
  }
});

async function init() {
  applyI18n();
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    currentTabId = tab.id;
    try {
      const u = new URL(tab.url);
      // только настоящие сайты: у служебных страниц браузера и у страниц самого
      // расширения hostname — UUID вида e5fc0d4d-…, и человек видел его в карточке
      currentHost = /^https?:$/.test(u.protocol) && /\.[a-z0-9-]+$/i.test(u.hostname)
        ? u.hostname : "";
    } catch (err) {
      currentHost = "";
    }
  }
  const res = await send("getState");
  if (res && res.state) {
    state = res.state;
    render();
  }
  const overrides = await send("listTabOverrides");
  const map = new Map(overrides && overrides.overrides ? overrides.overrides : []);
  const cur = map.get(currentTabId) || "auto";
  for (const b of $$("#siteSwitch button")) b.classList.toggle("active", b.dataset.value === cur);

  showScreen("home");
  if (state && state.helperMissing) openInstallSheet();
  refresh();
  setInterval(refresh, 4000);
}

init();
