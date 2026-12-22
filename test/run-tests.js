const assert = require("node:assert/strict");

const {
  buildDraft,
  parseBlocks,
  channelSlug,
  buildBriefPayload,
  classifyStudioPage,
  parseDzenError,
  dzenLoginKind,
  isDzenCaptchaHtml,
  extractPublisherId,
  studioHtmlLooksLoggedIn,
  extractPublicationId,
  ratioFromDimensions,
  DEFAULT_BRIEF_RATIO,
  PUBLICATION_CHECK_MESSAGE,
} = require("../lib/publishers/dzen");
const {
  feedLooksLoggedIn,
  findSessionCookie,
  VK_POSTING_SELECTORS,
  POSTING_DIALOG_SELECTOR,
  POSTING_DIALOG_MARKERS,
  parsePostLimitCounter,
  describeNextBlocked,
  decideNextStep,
  inputAcceptsMedia,
  pickPostingFileInput,
  textLooksFilled,
} = require("../lib/publishers/vk");
const { normalize, isLoginUrl, LoginRequiredError } = require("../lib/publishers/base");
const { envValue } = require("../lib/env");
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
  assert.equal(channelSlug("https://dzen.ru/mychannel"), "mychannel");
});

test("ссылка с id канала", () => {
  assert.equal(channelSlug("https://dzen.ru/id/123456789"), "id/123456789");
});

test("ссылка из студии", () => {
  assert.equal(channelSlug("https://dzen.ru/profile/editor/mychannel"), "mychannel");
});

test("ссылка без протокола", () => {
  assert.equal(channelSlug("dzen.ru/mychannel"), "mychannel");
});

test("просто название канала", () => {
  assert.equal(channelSlug(" mychannel "), "mychannel");
});

test("хвостовой слеш и параметры", () => {
  assert.equal(channelSlug("https://dzen.ru/mychannel/?utm_source=test"), "mychannel");
});

test("чужая площадка отклоняется", () => {
  assert.throws(() => channelSlug("https://vk.com/mychannel"), /dzen\.ru/);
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
  const draft = buildDraft("Привет, ссылка: https://dzen.ru/mychannel — конец");
  const block = draft.raw.blocks[0];
  assert.equal(block.entityRanges.length, 1);
  assert.equal(block.entityRanges[0].offset, 16);
  assert.equal(block.entityRanges[0].length, 25);
  assert.equal(draft.raw.entityMap[0].type, "LINK");
  assert.equal(draft.raw.entityMap[0].data.url, "https://dzen.ru/mychannel");
});

test("точка и запятая после ссылки не входят в адрес", () => {
  const draft = buildDraft("См. https://dzen.ru/mychannel. Спасибо");
  const entity = draft.raw.entityMap[0];
  assert.equal(entity.data.url, "https://dzen.ru/mychannel");
  assert.equal(draft.raw.blocks[0].entityRanges[0].length, 25);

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
  assert.equal(isLoginUrl("https://vk.com/mychannel"), false);
  assert.equal(isLoginUrl("https://dzen.ru/mychannel"), false);
});

test("нормализация ссылок из настроек", () => {
  assert.equal(normalizeUrl("vk.com/mychannel"), "https://vk.com/mychannel");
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

console.log("Дзен: вход и Студия");

test("редиректы входа Дзена распознаются по хостам", () => {
  assert.equal(dzenLoginKind("https://login.vk.com/?act=login"), "vk");
  assert.equal(dzenLoginKind("https://id.vk.com/auth?client_id=1"), "vk");
  assert.equal(dzenLoginKind("https://passport.yandex.ru/auth?retpath=x"), "yandex");
  assert.equal(dzenLoginKind("https://sso.passport.yandex.ru/push?uuid=1"), "yandex");
  assert.equal(dzenLoginKind("https://oauth.yandex.ru/authorize?response_type=code"), "yandex");
  assert.equal(dzenLoginKind("https://dzen.ru/login"), "dzen");
  assert.equal(dzenLoginKind("https://dzen.ru/showcaptcha?retpath=x"), "captcha");
  assert.equal(dzenLoginKind("https://dzen.ru/mychannel"), "");
});

test("страница входа на login.vk.com не считается Студией", () => {
  const page = classifyStudioPage({
    status: 200,
    url: "https://login.vk.com/?act=login&to=dzen",
    html: "<html><title>Вход ВКонтакте</title></html>",
  });
  assert.equal(page.state, "needs_login");
  assert.equal(page.reason, "vk");
});

test("капча Дзена не считается входом", () => {
  const html = '<html><head><title>Вы не робот?</title></head><body><div class="captcha_smart"></div></body></html>';
  assert.equal(isDzenCaptchaHtml(html), true);
  assert.equal(
    isDzenCaptchaHtml('<html><head><title>Дзен</title></head><body><div id="captcha"></div></body></html>'),
    false,
  );
  const page = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/profile/editor/create",
    html,
  });
  assert.equal(page.state, "captcha");
});

test("Студия с publisherId в кавычках и с экранированием считается входом", () => {
  const plain = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/profile/editor/id/621fa04fa3cab778191cd8c4",
    html: '<script>window._params={"publisherId":"621fa04fa3cab778191cd8c4"};</script>',
  });
  assert.equal(plain.state, "studio");
  assert.equal(plain.publisherId, "621fa04fa3cab778191cd8c4");

  const escapedHtml =
    '<script>window._params=({"ssrData":{"profile":{\\"publisher\\":{\\"id\\":\\"abc123def456\\",\\"nickname\\":\\"mychannel\\"},\\"user\\":{\\"login\\":\\"me\\"}},\\"accessData\\":{\\"canWrite\\":true}}});</script>';
  assert.equal(extractPublisherId(escapedHtml), "abc123def456");
  assert.equal(studioHtmlLooksLoggedIn(escapedHtml), true);
  const escaped = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/profile/editor/mychannel",
    html: escapedHtml,
  });
  assert.equal(escaped.state, "studio");
  assert.equal(escaped.publisherId, "abc123def456");
});

test("объект publisher с вложенными полями разбирается без regex-ошибок", () => {
  const html = JSON.stringify({
    ssrData: {
      profile: {
        publisher: {
          id: "621fa04fa3cab778191cd8c4",
          logo: { id: "logo-1", sizes: { orig: { width: 100, height: 100 } } },
          nickname: { raw: "mychannel" },
        },
        user: { login: "me" },
      },
      accessData: { canWrite: true },
    },
  });
  assert.equal(extractPublisherId(html), "621fa04fa3cab778191cd8c4");
  assert.equal(studioHtmlLooksLoggedIn(html), true);
});

test("публичная страница канала без publisherId не считается Студией", () => {
  const html = '<html><title>Мой канал | Дзен</title><script>{"publisher_id":"621fa04fa3cab778191cd8c4"}</script></html>';
  assert.equal(extractPublisherId(html), "");
  assert.equal(studioHtmlLooksLoggedIn(html), false);
  const page = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/id/621fa04fa3cab778191cd8c4",
    html,
  });
  assert.equal(page.state, "public");
});

test("анонимная страница редактора с passportLinks.login требует вход", () => {
  const page = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/profile/editor/new",
    html: '<script>{"passportLinks":{"login":"https://passport.yandex.ru/auth"}}</script>',
  });
  assert.equal(page.state, "needs_login");
});

test("isAuthorized:false и отсутствие маркеров не дают ложный вход", () => {
  assert.equal(studioHtmlLooksLoggedIn('{"isAuthorized":false}'), false);
  const page = classifyStudioPage({
    status: 200,
    url: "https://dzen.ru/profile/editor/create",
    html: '<html><script>{"isAuthorized":false}</script></html>',
  });
  assert.equal(page.state, "unknown");
});

console.log("Дзен: тело публикации короткого поста");

test("payload краткого поста повторяет формат Студии", () => {
  const draft = buildDraft("Привет, мир!");
  const payload = buildBriefPayload({
    publicationId: "pub-1",
    draft,
    images: [{ id: "img-1", sizes: { orig: { width: 1920, height: 1080 } } }],
  });
  assert.equal(payload.id, "pub-1");
  assert.deepEqual(payload.preview, { title: "", snippet: "Привет, мир!" });
  assert.equal("galleryPreviewImages" in payload.preview, false);
  assert.equal(payload.snippetFrozen, false);
  assert.equal(payload.hasNativeAds, false);
  assert.equal(payload.commentsFlagState, "on");
  assert.equal(payload.delayedPublicationFlagState, "off");
  assert.equal(payload.visibleComments, "subscribe-visible");
  assert.equal(payload.visibilityType, "all");
  assert.deepEqual(payload.premiumTariffs, []);
  assert.deepEqual(payload.commentsPremiumTariffs, []);
  assert.deepEqual(payload.tagsInput, { tags: [], detectedTagsShown: false });
  assert.equal(payload.darkPost, false);
  assert.equal("fp" in payload, false);

  const state = JSON.parse(payload.articleContent.contentState);
  assert.equal(state.gallery.ratio, "ratio-16x9");
  assert.equal(state.gallery.baseRatio, "ratio-16x9");
  assert.deepEqual(state.gallery.items, [{ imageId: { id: "img-1" } }]);
  const content = JSON.parse(state.content);
  assert.equal(content.blocks[0].text, "Привет, мир!");
});

test("пост без фото использует галерею по умолчанию 4:3", () => {
  const payload = buildBriefPayload({
    publicationId: "pub-2",
    draft: buildDraft("Текст без фото"),
    images: [],
  });
  const state = JSON.parse(payload.articleContent.contentState);
  assert.equal(state.gallery.ratio, DEFAULT_BRIEF_RATIO);
  assert.equal(state.gallery.ratio, "ratio-4x3");
  assert.equal(state.gallery.baseRatio, "ratio-4x3");
  assert.deepEqual(state.gallery.items, []);
});

test("соотношение сторон фото подбирается ближайшее", () => {
  assert.equal(ratioFromDimensions(1920, 1080), "ratio-16x9");
  assert.equal(ratioFromDimensions(1600, 1200), "ratio-4x3");
  assert.equal(ratioFromDimensions(1080, 1350), "ratio-4x5");
  assert.equal(ratioFromDimensions(1000, 1000), "ratio-1x1");
  assert.equal(ratioFromDimensions(0, 0), "ratio-4x3");
});

test("идентификатор черновика извлекается из разных форм ответа", () => {
  assert.equal(extractPublicationId({ id: "pub-1" }), "pub-1");
  assert.equal(extractPublicationId({ publication: { id: "pub-2" } }), "pub-2");
  assert.equal(extractPublicationId({ result: { id: "pub-3" } }), "pub-3");
  assert.equal(extractPublicationId({ result: { publicationId: 42 } }), "42");
  assert.equal(extractPublicationId(null), "");
});

console.log("Дзен: ошибки API");

test("капча в ошибке API даёт код CAPTCHA и ссылку из корня", () => {
  const error = parseDzenError(400, {
    errors: [{ type: "captcha-required-error", message: "Подтвердите, что вы не робот" }],
    captchaLink: "https://dzen.ru/captcha?key=1",
  });
  assert.equal(error.code, "CAPTCHA");
  assert.equal(error.details.type, "captcha-required-error");
  assert.equal(error.details.captchaLink, "https://dzen.ru/captcha?key=1");

  const invalid = parseDzenError(400, {
    errors: [{ type: "invalid-captcha-error", message: "" }],
  });
  assert.equal(invalid.code, "CAPTCHA");
});

test("ошибка проверки канала и недействительный CSRF распознаются", () => {
  const check = parseDzenError(400, {
    errors: [{ type: "publications-count-check-error", message: "" }],
  });
  assert.match(check.message, new RegExp(PUBLICATION_CHECK_MESSAGE));
  const csrf = parseDzenError(400, {
    errors: [{ type: "invalid-csrf-token-error", message: "Invalid csrf token" }],
  });
  assert.equal(csrf.code, "CSRF_INVALID");
  assert.equal(csrf.details.csrfInvalid, true);
});

test("ошибка авторизации API требует войти", () => {
  const error = parseDzenError(401, {
    errors: [{ type: "unauthorized-error", message: "Unauthorized" }],
  });
  assert.equal(error instanceof LoginRequiredError, true);
  assert.equal(error.code, "LOGIN_REQUIRED");
});

test("обычная ошибка API содержит сообщение сервера", () => {
  const error = parseDzenError(400, {
    errors: [{ type: "some-error", message: "Текст не может быть пустым" }],
  });
  assert.match(error.message, /Текст не может быть пустым/);
  assert.equal(error.details.status, 400);

  const plain = parseDzenError(500, null, "");
  assert.match(plain.message, /500/);
});

console.log("ВКонтакте: новый редактор");

test("селекторы нового редактора ВКонтакте соответствуют актуальной модалке", () => {
  assert.equal(VK_POSTING_SELECTORS.input, '[data-testid="posting_base_screen_input_message"]');
  assert.equal(VK_POSTING_SELECTORS.next, '[data-testid="posting_base_screen_next"]');
  assert.equal(VK_POSTING_SELECTORS.createArticle, '[data-testid="posting_base_create_article"]');
  assert.equal(VK_POSTING_SELECTORS.submit, '[data-testid="posting_submit_button"]');
  assert.equal(
    VK_POSTING_SELECTORS.storySwitch,
    '[data-testid="posting_settings_repost_to_story_switch"]',
  );
});

test("счётчик лимита текста ВКонтакте разбирается", () => {
  assert.deepEqual(parsePostLimitCounter("Осталось 16050/16384"), { length: 16050, limit: 16384 });
  assert.deepEqual(parsePostLimitCounter("12345 / 10000"), { length: 12345, limit: 10000 });
  assert.equal(parsePostLimitCounter("12:30, 18.12.2026"), null);
  assert.equal(parsePostLimitCounter("0/0"), null);
  assert.equal(parsePostLimitCounter(""), null);
});

test("«Создать статью» никогда не заменяет «Далее»", () => {
  const next = decideNextStep({
    hasNextButton: true,
    nextEnabled: true,
    createArticleVisible: true,
    textLength: 2500,
    counter: { length: 2500, limit: 16384 },
  });
  assert.deepEqual(next, { action: "next" });

  const blocked = decideNextStep({
    hasNextButton: false,
    nextEnabled: false,
    createArticleVisible: true,
    textLength: 5000,
  });
  assert.equal(blocked.action, "blocked");
  assert.equal(blocked.reason, "create_article_instead");
  assert.match(blocked.message, /Создать статью/);
  assert.doesNotMatch(blocked.message, /Опубликовать/);

  const waiting = decideNextStep({
    hasNextButton: true,
    nextEnabled: false,
    createArticleVisible: true,
  });
  assert.equal(waiting.action, "wait");
});

test("превышение лимита символов даёт понятную ошибку", () => {
  const decision = decideNextStep({
    hasNextButton: true,
    nextEnabled: false,
    createArticleVisible: true,
    textLength: 20000,
    counter: { length: 20000, limit: 16384 },
  });
  assert.equal(decision.action, "blocked");
  assert.equal(decision.reason, "limit");
  assert.match(decision.message, /20000 из 16384 символов/);
  assert.match(decision.message, /Сократите текст/);

  const text = describeNextBlocked({
    textLength: 12000,
    counter: { length: 12000, limit: 10000 },
    createArticleVisible: true,
  });
  assert.match(text, /12000 из 10000 символов/);
});

test("проверка введённого текста выдерживает большие тексты", () => {
  const long = `${"Начало текста. ".repeat(50)}Конец текста.`;
  assert.equal(textLooksFilled(long, long), true);
  assert.equal(textLooksFilled(`  ${long.replace(/ /g, "\u00a0")}  `, long), true);
  assert.equal(textLooksFilled(long.slice(0, 200), long), false);
  assert.equal(textLooksFilled("", long), false);
});

test("accept поля загрузки ВКонтакте распознаётся по типу медиа", () => {
  const mixed =
    "video/*,.avi,.mp4,.3gp,.mpeg,.mov,.flv,.f4v,.wmv,.mkv,.webm,.vob,.rm,.rmvb,.m4v,.mpg,.ogv,.ts,.m2ts,.mts,.mxf,.quicktime,image/jpeg,image/png,image/gif,image/heic,image/heif,image/webp";
  const photoOnly = "image/jpeg,image/png,image/gif,image/heic,image/heif,image/webp";
  const videoOnly = "video/*,.avi,.mp4,.mov,.quicktime";

  assert.equal(inputAcceptsMedia(mixed, "image"), true);
  assert.equal(inputAcceptsMedia(mixed, "video"), true);
  assert.equal(inputAcceptsMedia(photoOnly, "image"), true);
  assert.equal(inputAcceptsMedia(photoOnly, "video"), false);
  assert.equal(inputAcceptsMedia(videoOnly, "video"), true);
  assert.equal(inputAcceptsMedia(videoOnly, "image"), false);
  assert.equal(inputAcceptsMedia("image/*", "video"), false);
  assert.equal(inputAcceptsMedia("", "video"), true);
});

test("поле прикрепления выбирается с подходящим accept, а не drop-зона", () => {
  const candidates = [
    { accept: "image/jpeg,image/png", testid: "", inDragAndDrop: false, visible: false },
    { accept: "", testid: "", inDragAndDrop: true, visible: false },
    {
      accept: "video/*,image/jpeg",
      testid: "posting_base_screen_download_from_device",
      inDragAndDrop: false,
      visible: false,
    },
  ];

  assert.equal(pickPostingFileInput(candidates, "image"), 2);
  assert.equal(pickPostingFileInput(candidates, "video"), 2);
  assert.equal(pickPostingFileInput([candidates[0]], "video"), -1);
  assert.equal(pickPostingFileInput([candidates[1]], "video"), 0);

  // Drop-зона с пустым accept используется как запасной вариант.
  const realDom = [
    { accept: "video/*,image/jpeg", testid: "", inDragAndDrop: false, visible: true },
    { accept: "", testid: "", inDragAndDrop: true, visible: true },
  ];
  assert.equal(pickPostingFileInput(realDom, "image"), 0);
  assert.equal(pickPostingFileInput(realDom, "video"), 0);
});

test("окно публикации ВК отличается от посторонних диалогов", () => {
  assert.match(POSTING_DIALOG_SELECTOR, /posting_modal_box/);
  assert.match(POSTING_DIALOG_SELECTOR, /role="dialog"/);
  assert.match(POSTING_DIALOG_SELECTOR, /:visible/);
  assert.ok(POSTING_DIALOG_MARKERS.includes('[data-testid="posting_base_screen_input_message"]'));
  assert.ok(POSTING_DIALOG_MARKERS.includes('[data-testid="posting_base_screen_draganddrop"]'));
  assert.ok(
    POSTING_DIALOG_MARKERS.includes('[data-testid="posting_base_screen_download_from_device"]'),
  );
});

console.log("Совместимость с переменными окружения прошлых версий");

test("новая переменная имеет приоритет над прежней", () => {
  process.env.PUBLISHER_TEST_SETTING = "new";
  process.env.OLDAPP_TEST_SETTING = "old";
  assert.equal(envValue("PUBLISHER_TEST_SETTING"), "new");
  delete process.env.PUBLISHER_TEST_SETTING;
  assert.equal(envValue("PUBLISHER_TEST_SETTING"), "old");
  delete process.env.OLDAPP_TEST_SETTING;
  assert.equal(envValue("PUBLISHER_TEST_SETTING"), "");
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
