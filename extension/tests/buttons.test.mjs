/* Кнопка без обработчика — невидимый дефект: в попапе она выглядит рабочей,
 * нажимается и ничего не делает. Именно так прожила «Перезапустить» в карточке
 * помощника: <button id="btnRestart"> был, а в popup.js ни слушателя, ни команды
 * в помощнике (человек сообщил об этом словами «не отрабатывает кнопка»).
 *
 * Тест статический, но ловит весь класс целиком и не требует браузера.
 *
 * Run: node --test extension/tests/buttons.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

const html = fs.readFileSync(path.join(extDir, "popup.html"), "utf8");
const js = fs.readFileSync(path.join(extDir, "popup.js"), "utf8");

// Кнопки, которые рисуются из JS или обрабатываются делегированием на контейнер.
// Список явный: добавление сюда — осознанное решение, а не обход проверки.
const HANDLED_ELSEWHERE = new Set();

function buttonIds() {
  return [...html.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
}

test("у каждой кнопки с id в попапе есть обработчик в popup.js", () => {
  const ids = buttonIds();
  assert.ok(ids.length > 5, "кнопки не найдены — сломался разбор popup.html");
  const dead = ids.filter((id) => {
    if (HANDLED_ELSEWHERE.has(id)) return false;
    return !js.includes(`"#${id}"`) && !js.includes(`'#${id}'`);
  });
  assert.deepEqual(dead, [], `кнопки без обработчика: ${dead.join(", ")}`);
});

test("кнопки без id обрабатываются делегированием по data-атрибуту", () => {
  const noId = [...html.matchAll(/<button[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => !/\bid=/.test(tag));
  assert.ok(noId.length > 0, "ожидались кнопки-переключатели без id");
  for (const tag of noId) {
    const attr = tag.match(/data-(value|list|screen)=/);
    assert.ok(attr, `кнопка без id и без data-атрибута: ${tag}`);
    assert.ok(
      js.includes(`dataset.${attr[1]}`),
      `нет делегированного обработчика для data-${attr[1]} (${tag})`,
    );
  }
});

test("служебные команды из попапа существуют в background.js", () => {
  // «Перезапустить» → restartHelper: команда должна быть в switch, иначе кнопка
  // отправит сообщение в никуда и промолчит.
  const bg = fs.readFileSync(path.join(extDir, "background.js"), "utf8");
  const cmds = [...js.matchAll(/send\("([A-Za-z_]+)"/g)].map((m) => m[1]);
  const unique = [...new Set(cmds)];
  const missing = unique.filter((c) => !bg.includes(`case "${c}"`));
  assert.deepEqual(missing, [], `команды без обработчика в background.js: ${missing.join(", ")}`);
});
