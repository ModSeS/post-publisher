const assert = require("node:assert/strict");

const { buildDraft, parseBlocks, channelSlug } = require("../lib/publishers/dzen");
const { feedLooksLoggedIn, findSessionCookie } = require("../lib/publishers/vk");
const { normalize, isLoginUrl } = require("../lib/publishers/base");
const { normalizeUrl } = require("../lib/config");
const { compareVersions, normalizeVersion } = require("../lib/updater");

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  FAIL ${name}`);
    console.error(String(error.stack ?? error).split("\n").slice(0, 6).join("\n"));
  }
}

console.log("Ссылки на каналы Дзена");

test("обычная ссылка на канал", () => {
  assert.equal(channelSlug("https://dzen.ru/rkczrb"), "rkczrb");
});

test("ссылка с id канала", () => {
  assert.equal(channelSlug("https://dzen.ru/id/123456789"), "id/123456789");
});

test("ссылка из студии", () => {
  assert.equal(channelSlug("https://dzen.ru/profile/editor/rkczrb"), "rkczrb");
});

test("ссылка без протокола", () => {
  assert.equal(channelSlug("dzen.ru/rkczrb"), "rkczrb");
});

test("просто название канала", () => {
  assert.equal(channelSlug(" rkczrb "), "rkczrb");
});

test("хвостовой слеш и параметры", () => {
  assert.equal(channelSlug("https://dzen.ru/rkczrb/?utm_source=test"), "rkczrb");
});

test("чужая площадка отклоняется", () => {
  assert.throws(() => channelSlug("https://vk.com/rkczrb"), /dzen\.ru/);
});

test("пустая ссылка отклоняется", () => {
  assert.throws(() => channelSlug("   "), /Укажите ссылку/);
});

console.log("Разбор текста для Дзена");

test("заголовки, списки и цитаты", () => {
  const blocks = parseBlocks(
    ["## Раздел", "### Подраздел", "- пункт", "1. первый", "> цитата", "обычный текст"].join(
      "\n",
    ),
  );
  assert.deepEqual(
    blocks.map((block) => block.type),
    [
      "header-two",
      "header-three",
      "unordered-list-item",
      "ordered-list-item",
      "blockquote",
      "unstyled",
    ],
  );
});

test("пустые строки пропускаются", () => {
  const blocks = parseBlocks("Первая\n\n\nВторая\n");
  assert.equal(blocks.length, 2);
  assert.deepEqual(
    blocks.map((block) => block.text),
    ["Первая", "Вторая"],
  );
});

test("ссылки превращаются в сущности с верными смещениями", () => {
  const draft = buildDraft("Привет, ссылка: https://dzen.ru/rkczrb — конец");
  const block = draft.raw.blocks[0];
  assert.equal(block.entityRanges.length, 1);
  assert.equal(block.entityRanges[0].offset, 16);
  assert.equal(block.entityRanges[0].length, 22);
  assert.equal(draft.raw.entityMap[0].type, "LINK");
  assert.equal(draft.raw.entityMap[0].data.url, "https://dzen.ru/rkczrb");
});

test("точка и запятая после ссылки не входят в адрес", () => {
  const draft = buildDraft("См. https://dzen.ru/rkczrb. Спасибо");
  const entity = draft.raw.entityMap[0];
  assert.equal(entity.data.url, "https://dzen.ru/rkczrb");
  assert.equal(draft.raw.blocks[0].entityRanges[0].length, 22);

  const second = buildDraft("Ссылки: https://a.ru, https://b.ru/path.");
  assert.equal(second.raw.entityMap[0].data.url, "https://a.ru");
  assert.equal(second.raw.entityMap[1].data.url, "https://b.ru/path");
});

test("несколько ссылок на одной строке", () => {
  const draft = buildDraft("https://a.ru и https://b.ru/путь");
  const block = draft.raw.blocks[0];
  assert.equal(block.entityRanges.length, 2);
  assert.equal(draft.raw.entityMap[1].data.url, "https://b.ru/путь");
});

test("сниппет берётся из обычных абзацев", () => {
  const draft = buildDraft("## Заголовок\nПервый абзац\nВторой абзац");
  assert.equal(draft.snippet, "Первый абзац\nВторой абзац");
});

test("текст без разметки остаётся текстом", () => {
  const draft = buildDraft("Просто пост");
  assert.equal(draft.raw.blocks.length, 1);
  assert.equal(draft.raw.blocks[0].type, "unstyled");
  assert.deepEqual(draft.raw.blocks[0].entityRanges, []);
});

console.log("Общие помощники");

test("нормализация пробелов", () => {
  assert.equal(normalize("  Привет\u00a0 мир  "), "Привет мир");
});

test("определение страниц входа", () => {
  assert.equal(isLoginUrl("https://login.vk.com/?act=login"), true);
  assert.equal(isLoginUrl("https://login.vk.ru/?act=login"), true);
  assert.equal(isLoginUrl("https://vk.ru/login"), true);
  assert.equal(isLoginUrl("https://sso.passport.yandex.ru/push"), true);
  assert.equal(isLoginUrl("https://vk.com/rkczrb"), false);
  assert.equal(isLoginUrl("https://dzen.ru/rkczrb"), false);
});

test("нормализация ссылок из настроек", () => {
  assert.equal(normalizeUrl("vk.com/rkczrb"), "https://vk.com/rkczrb");
  assert.equal(normalizeUrl(" https://ok.ru/group/123/ "), "https://ok.ru/group/123");
  assert.throws(() => normalizeUrl("не ссылка"), /Ссылка указана неверно/);
});

console.log("Проверка входа ВКонтакте");

test("сессия на vk.ru распознаётся", () => {
  const cookie = findSessionCookie([
    { name: "remixlang", value: "0" },
    { name: "remixsid", value: "secret", domain: ".vk.ru" },
  ]);
  assert.equal(cookie?.name, "remixsid");
});

test("пустая cookie не считается входом", () => {
  assert.equal(findSessionCookie([{ name: "remixsid", value: "" }]), null);
  assert.equal(findSessionCookie([]), null);
});

test("лента vk.ru считается входом", () => {
  assert.equal(feedLooksLoggedIn(200, "https://vk.ru/feed", "<html>Лента</html>"), true);
});

test("лента vk.com считается входом", () => {
  assert.equal(feedLooksLoggedIn(200, "https://vk.com/feed", "<html>Лента</html>"), true);
});

test("главная страница без входа не считается лентой", () => {
  assert.equal(feedLooksLoggedIn(200, "https://vk.com/", "<html>Войти</html>"), false);
});

test("форма входа на странице отменяет вход", () => {
  assert.equal(
    feedLooksLoggedIn(200, "https://vk.ru/feed", '<input type="password" name="pass">'),
    false,
  );
});

test("капча не считается входом", () => {
  assert.equal(
    feedLooksLoggedIn(200, "https://vk.ru/feed", '<form id="captcha_form"></form>'),
    false,
  );
});

test("чужой сайт и ошибка не считаются входом", () => {
  assert.equal(feedLooksLoggedIn(200, "https://example.com/feed", ""), false);
  assert.equal(feedLooksLoggedIn(302, "https://vk.ru/feed", ""), false);
});

console.log("Проверка версий");

test("версия с префиксом v", () => {
  assert.equal(normalizeVersion("v1.0.1"), "1.0.1");
});

test("предрелизная версия сравнивается по основной", () => {
  assert.equal(normalizeVersion("1.0.0-beta.1"), "1.0.0");
});

test("новая версия больше старой", () => {
  assert.equal(compareVersions("1.0.1", "1.0.0"), 1);
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
});

test("одинаковые версии равны", () => {
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
});

test("старая версия меньше новой", () => {
  assert.equal(compareVersions("0.9.9", "1.0.0"), -1);
});

if (failures.length) {
  console.error(`\nТестов не пройдено: ${failures.length}`);
  process.exitCode = 1;
} else {
  console.log(`\nВсе тесты пройдены: ${passed}`);
}
