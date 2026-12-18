const {
  LoginRequiredError,
  PublishError,
  delay,
  isLoginUrl,
  normalize,
  findVisible,
  clickFirst,
  fillEditor,
  attachImages,
  attachVideos,
  ensureFromGroup,
  clickPublish,
  confirmPublishIfAsked,
  waitForSuccess,
  captureDiagnostics,
  clickLocator,
} = require("./base");
const { USER_AGENT } = require("../browser");

const SESSION_COOKIE_NAMES = ["remixsid", "remixsid6", "remixsid2"];
const SESSION_URLS = ["https://vk.com", "https://vk.ru"];
const FEED_URL = "https://vk.ru/feed";
const FEED_CHECK_INTERVAL = 30000;
const LEGACY_EDITOR_SELECTORS = [
  "#posting_field",
  ".posting_field",
  '[data-testid="posting-field"]',
];
const NEW_EDITOR_SELECTOR = '[role="dialog"] [contenteditable="true"][role="textbox"]';
// Новый редактор ВКонтакте (VKUI PostingModal). На базовом экране:
//  - поле ввода текста posting_base_screen_input_message;
//  - основная кнопка «Далее» posting_base_screen_next;
//  - вторичная кнопка «Создать статью» posting_base_create_article (открывает
//    редактор статьи, это НЕ публикация и НЕ переход к настройкам);
//  - кнопка публикации posting_submit_button появляется только на следующем
//    экране настроек.
const POSTING_INPUT_SELECTOR = '[data-testid="posting_base_screen_input_message"]';
const POSTING_NEXT_SELECTOR = '[data-testid="posting_base_screen_next"]';
const POSTING_CREATE_ARTICLE_SELECTOR = '[data-testid="posting_base_create_article"]';
const POSTING_SUBMIT_SELECTOR = '[data-testid="posting_submit_button"]';
const POSTING_MODAL_SELECTOR =
  '[data-testid="posting_modal_box"], [role="dialog"][aria-modal="true"]';
const POSTING_STORY_SWITCH_SELECTOR =
  '[data-testid="posting_settings_repost_to_story_switch"]';
const POSTING_SETTINGS_MARKERS = [
  POSTING_SUBMIT_SELECTOR,
  '[data-testid="posting_publish_now_button"]',
  '[data-testid="posting_postponed_publish_button"]',
  '[data-testid="posting_suggest_button"]',
  '[data-testid="posting_save_button"]',
  POSTING_STORY_SWITCH_SELECTOR,
];
const POSTING_SUBMIT_SELECTORS = [
  POSTING_SUBMIT_SELECTOR,
  '[data-testid="posting_publish_now_button"]',
  '[data-testid="posting_postponed_publish_button"]',
  '[data-testid="posting_suggest_button"]',
];
const VK_POSTING_SELECTORS = {
  modal: POSTING_MODAL_SELECTOR,
  input: POSTING_INPUT_SELECTOR,
  next: POSTING_NEXT_SELECTOR,
  createArticle: POSTING_CREATE_ARTICLE_SELECTOR,
  submit: POSTING_SUBMIT_SELECTOR,
  storySwitch: POSTING_STORY_SWITCH_SELECTOR,
};
const NEXT_TEXT_RE = /^(?:Далее|Next)$/i;
const SETTINGS_BUTTON_TEXT_RE =
  /^(?:Опубликовать|Опубликовать запись|Опубликовать пост|Опубликовать сейчас|Запостить|Отправить|Publish|Сохранить черновик|Запланировать|Save draft|Schedule)$/i;
const STORY_CROSSPOST_TEXT_RE = /Опубликовать в\s*истории|Post to\s*stor(?:y|ies)/i;
const POSTING_MENU_ITEM_RE =
  /^(?:Пост|Пост в канал|Создать пост|Создать запись|Новая запись|Написать пост|Написать запись|Запись)$/i;
const PUBLISH_TEXT_RE =
  /^(?:Опубликовать|Опубликовать запись|Опубликовать пост|Опубликовать сейчас|Запостить|Отправить|Publish)$/i;
const PUBLISH_DIRECT_SELECTORS = [
  "#posting_submit",
  ".posting_submit",
  '[data-testid="posting_submit"]',
  '[data-testid="posting_submit_button"]',
  '[data-testid="posting_publish_button"]',
  '[data-testid="posting_publish"]',
  '[data-testid="posting_submit_post"]',
];

let feedCheck = { at: 0, result: null };

function debugLog(...args) {
  if (process.env.VK_DEBUG) console.log("[vk]", ...args);
}

function findSessionCookie(cookies = []) {
  return (
    cookies.find(
      (cookie) => SESSION_COOKIE_NAMES.includes(cookie.name) && String(cookie.value ?? "").trim(),
    ) ?? null
  );
}

async function hasSessionCookie(context) {
  for (const url of SESSION_URLS) {
    const cookies = await context.cookies(url).catch(() => []);
    if (findSessionCookie(cookies)) return true;
  }
  return false;
}

function feedLooksLoggedIn(status, url, html = "") {
  if (status !== 200) return false;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (!/(^|\.)vk\.(com|ru)$/i.test(parsed.hostname)) return false;
  if (parsed.pathname !== "/feed") return false;
  if (/login_form|name=["']pass["']|id=["']index_login_form/i.test(html)) return false;
  if (/<form[^>]+(?:id|class)=["'][^"']*captcha/i.test(html)) return false;

  return true;
}

async function checkLogin(context) {
  if (!context) {
    return { state: "unknown", message: "Браузер не запущен." };
  }

  if (await hasSessionCookie(context)) {
    return { state: "connected", message: "Вход во ВКонтакте выполнен." };
  }

  const now = Date.now();
  if (feedCheck.result && now - feedCheck.at < FEED_CHECK_INTERVAL) {
    return feedCheck.result;
  }

  try {
    const response = await context.request.get(FEED_URL, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
      maxRedirects: 10,
      timeout: 30000,
    });
    const connected = feedLooksLoggedIn(response.status(), response.url(), await response.text());
    const result = connected
      ? { state: "connected", message: "Вход во ВКонтакте выполнен." }
      : { state: "needs_login", message: "Нужно войти во ВКонтакте." };
    feedCheck = { at: now, result };
    return result;
  } catch (error) {
    return { state: "unknown", message: normalize(error.message).slice(0, 200) };
  }
}

function parsePostLimitCounter(text) {
  const source = String(text ?? "");
  const re = /(?:^|[^\d])(\d{1,7})\s*\/\s*(\d{1,7})(?!\d)/g;
  let best = null;
  let match;
  while ((match = re.exec(source))) {
    const length = Number(match[1]);
    const limit = Number(match[2]);
    if (!Number.isFinite(length) || !Number.isFinite(limit) || limit <= 0) continue;
    const candidate = { length, limit };
    if (!best || Math.abs(limit - length) < Math.abs(best.limit - best.length)) {
      best = candidate;
    }
  }
  return best;
}

function describeNextBlocked({
  textLength = 0,
  counter = null,
  createArticleVisible = false,
  hasNextButton = true,
} = {}) {
  const length = counter?.length ?? textLength;
  const limit = counter?.limit ?? 0;
  if (limit > 0 && length > limit) {
    return `Текст не помещается в запись ВКонтакте: ${length} из ${limit} символов. Сократите текст и повторите публикацию.`;
  }
  if (!hasNextButton && createArticleVisible) {
    return "ВКонтакте показал только кнопку «Создать статью» вместо перехода к публикации. Обычно так бывает, когда текст слишком длинный для обычной записи — сократите текст и повторите публикацию.";
  }
  if (limit > 0) {
    return `Кнопка «Далее» во ВКонтакте осталась неактивной (${length} из ${limit} символов). Подождите немного и повторите публикацию.`;
  }
  return "Кнопка «Далее» во ВКонтакте осталась неактивной. Возможно, ВКонтакте не загрузил настройки публикации или не принял текст — подождите немного и повторите публикацию.";
}

function decideNextStep({
  hasNextButton = false,
  nextEnabled = false,
  createArticleVisible = false,
  textLength = 0,
  counter = null,
} = {}) {
  if (hasNextButton && nextEnabled) return { action: "next" };
  if (counter && counter.limit > 0 && counter.length > counter.limit) {
    return {
      action: "blocked",
      reason: "limit",
      message: describeNextBlocked({ textLength, counter, createArticleVisible, hasNextButton }),
    };
  }
  if (!hasNextButton && createArticleVisible) {
    return {
      action: "blocked",
      reason: "create_article_instead",
      message: describeNextBlocked({
        textLength,
        counter,
        createArticleVisible,
        hasNextButton: false,
      }),
    };
  }
  return { action: "wait" };
}

async function findNewEditor(page, timeout = 8000) {
  return findVisible(
    page,
    [
      POSTING_INPUT_SELECTOR,
      NEW_EDITOR_SELECTOR,
      '[role="dialog"] [contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
    ],
    { timeout },
  );
}

async function openNewComposer(page) {
  const debug = (...args) => {
    if (process.env.VK_DEBUG) console.log("[vk]", ...args);
  };

  let editor = await findNewEditor(page, 1500);
  if (editor) return editor;

  const create = page.getByRole("button", { name: /^Создать$/ }).first();
  const createCount = await create.count().catch(() => 0);
  const createVisible = createCount > 0 && (await create.isVisible().catch(() => false));
  debug("create", createCount, createVisible);
  if (createVisible) {
    await clickLocator(create);
    await delay(1500);
  }

  const menu = page
    .locator('[role="dialog"]')
    .filter({ hasText: /Пост в канал|История|Клип/ })
    .last();
  const hasMenu = (await menu.count().catch(() => 0)) > 0 && (await menu.isVisible().catch(() => false));
  debug("menu", hasMenu, (await page.locator('[role="dialog"]').count().catch(() => 0)));
  const scope = hasMenu ? menu : page;

  for (const label of [/^Пост$/, /^Пост в канал$/]) {
    const item = scope.getByText(label, { exact: true }).first();
    if (
      (await item.count().catch(() => 0)) > 0 &&
      (await item.isVisible().catch(() => false))
    ) {
      debug("click item", String(label));
      await clickLocator(item);
      editor = await findNewEditor(page, 8000);
      debug("editor after item", Boolean(editor));
      if (editor) return editor;
    } else {
      debug("item not found", String(label));
    }
  }

  return findNewEditor(page, 3000);
}

async function readPostingInputText(editor) {
  return editor
    .evaluate((el) => String(el.innerText ?? el.textContent ?? ""))
    .catch(() => "");
}

function textLooksFilled(current, expected) {
  const want = normalize(expected);
  const got = normalize(current);
  if (!want) return true;
  if (!got) return false;
  if (got === want) return true;
  const head = want.slice(0, Math.min(40, want.length));
  const tail = want.slice(-Math.min(40, want.length));
  return got.startsWith(head) && got.endsWith(tail) && got.length >= want.length - 8;
}

async function fillPostingText(page, editor, text) {
  const target = String(text ?? "");
  if (!target.trim()) return { ok: false, value: "" };

  await editor.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  await editor.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press("Control+A").catch(() => {});
  await page.keyboard.press("Backspace").catch(() => {});
  await delay(150);

  let filled = false;
  try {
    await editor.fill(target, { timeout: 8000 });
    filled = true;
  } catch {
    // ниже попробуем вставку с клавиатуры
  }
  await delay(250);
  let current = await readPostingInputText(editor);

  if (!filled || !textLooksFilled(current, target)) {
    await editor.click({ timeout: 5000 }).catch(() => {});
    await page.keyboard.press("Control+A").catch(() => {});
    await page.keyboard.press("Delete").catch(() => {});
    await delay(120);
    await page.keyboard.insertText(target).catch(() => {});
    await delay(350);
    current = await readPostingInputText(editor);
  }

  if (!textLooksFilled(current, target)) {
    await editor
      .evaluate((el, value) => {
        el.focus();
        el.textContent = value;
        el.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertText",
            data: value,
          }),
        );
      }, target)
      .catch(() => {});
    await delay(350);
    current = await readPostingInputText(editor);
  }

  return { ok: textLooksFilled(current, target), value: current };
}

async function findPostingNext(page) {
  const byTestId = await findVisible(page, [POSTING_NEXT_SELECTOR], { timeout: 0 });
  if (byTestId) return byTestId;
  return findVisible(page, [page.getByRole("button", { name: NEXT_TEXT_RE })], { timeout: 0 });
}

async function readPostingDialogText(page) {
  const dialog = page
    .locator(
      `[role="dialog"]:has(${POSTING_INPUT_SELECTOR}), [role="dialog"]:has(${POSTING_NEXT_SELECTOR}), [role="dialog"]:has(${POSTING_SUBMIT_SELECTOR})`,
    )
    .last();
  if ((await dialog.count().catch(() => 0)) > 0) {
    const text = await dialog.innerText({ timeout: 1500 }).catch(() => "");
    if (text) return text;
  }
  const modal = page.locator(POSTING_MODAL_SELECTOR).last();
  if ((await modal.count().catch(() => 0)) > 0) {
    const text = await modal.innerText({ timeout: 1500 }).catch(() => "");
    if (text) return text;
  }
  return "";
}

async function readNextDetails(page) {
  const dialogText = await readPostingDialogText(page);
  const counter = parsePostLimitCounter(dialogText);
  const input = page.locator(POSTING_INPUT_SELECTOR).first();
  const rawText =
    (await input.count().catch(() => 0)) > 0 ? await readPostingInputText(input) : "";
  return { counter, textLength: normalize(rawText).length };
}

// Ждём именно активированную основную кнопку «Далее». Вторичную «Создать статью»
// никогда не нажимаем: она открывает редактор статьи, а не настройки публикации.
async function waitForNextButton(page, { timeout = 25000 } = {}) {
  const deadline = Date.now() + timeout;
  let state = {
    button: null,
    hasNextButton: false,
    nextEnabled: false,
    createArticleVisible: false,
    counter: null,
    textLength: 0,
  };
  let decision = { action: "wait" };
  let details = { counter: null, textLength: 0 };
  let detailsAt = 0;

  for (;;) {
    const next = await findPostingNext(page);
    const createArticleVisible =
      (await findVisible(page, [POSTING_CREATE_ARTICLE_SELECTOR], { timeout: 0 })) !== null;
    let nextEnabled = false;
    if (next) {
      const enabled = await next.isEnabled().catch(() => false);
      const ariaDisabled = (await next.getAttribute("aria-disabled").catch(() => null)) === "true";
      const className = String((await next.getAttribute("class").catch(() => "")) ?? "");
      const busy =
        (await next.getAttribute("aria-busy").catch(() => null)) === "true" ||
        /loading/i.test(className);
      nextEnabled = enabled && !ariaDisabled && !busy;
    }

    if (next && nextEnabled) {
      details = await readNextDetails(page);
      return {
        enabled: true,
        button: next,
        hasNextButton: true,
        nextEnabled: true,
        createArticleVisible,
        counter: details.counter,
        textLength: details.textLength,
        decision: { action: "next" },
      };
    }

    if (next || createArticleVisible || Date.now() - detailsAt >= 1000) {
      details = await readNextDetails(page);
      detailsAt = Date.now();
    }

    state = {
      button: next,
      hasNextButton: Boolean(next),
      nextEnabled: false,
      createArticleVisible,
      counter: details.counter,
      textLength: details.textLength,
    };
    decision = decideNextStep(state);
    if (decision.action === "blocked" && decision.reason === "limit") {
      return { enabled: false, ...state, decision };
    }
    if (Date.now() >= deadline) break;
    await delay(350);
  }

  details = await readNextDetails(page).catch(() => details);
  state = { ...state, counter: details.counter, textLength: details.textLength };
  if (decision.action !== "blocked") {
    decision = {
      action: "blocked",
      reason: "timeout",
      message: describeNextBlocked({
        textLength: state.textLength,
        counter: state.counter,
        createArticleVisible: state.createArticleVisible,
        hasNextButton: state.hasNextButton,
      }),
    };
  }
  return { enabled: false, ...state, decision };
}

async function settingsScreenVisible(page) {
  for (const selector of POSTING_SETTINGS_MARKERS) {
    const found = await findVisible(page, [selector], { timeout: 0 });
    if (found) return true;
  }
  // В актуальной вёрстке ВКонтакте data-testid у кнопок может отсутствовать —
  // узнаём экран настроек по кнопкам «Опубликовать», «Запланировать»,
  // «Сохранить черновик» и переключателю «Опубликовать в истории».
  const buttons = page.getByRole("button", { name: SETTINGS_BUTTON_TEXT_RE });
  if (await findVisible(page, [buttons], { timeout: 0 })) return true;
  const storyText = page.getByText(STORY_CROSSPOST_TEXT_RE).first();
  if (await findVisible(page, [storyText], { timeout: 0 })) return true;
  const dialog = page.locator(POSTING_MODAL_SELECTOR).last();
  if (await dialog.isVisible().catch(() => false)) {
    const heading = dialog.getByText(/^Настройки$/).first();
    if (await heading.isVisible().catch(() => false)) return true;
  }
  return false;
}

async function waitForSettingsScreen(page, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  do {
    if (await settingsScreenVisible(page)) return true;
    if (Date.now() < deadline) await delay(300);
  } while (Date.now() < deadline);
  return false;
}

async function readToggleChecked(toggle) {
  const tag = await toggle
    .evaluate((el) => el.tagName.toLowerCase())
    .catch(() => "");
  if (tag === "input") {
    return toggle.isChecked().catch(() => false);
  }
  const aria = await toggle.getAttribute("aria-checked").catch(() => null);
  if (aria !== null) return aria === "true";
  const input = toggle.locator('input[type="checkbox"]').first();
  if ((await input.count().catch(() => 0)) > 0) {
    return input.isChecked().catch(() => false);
  }
  return false;
}

async function disableStoryCrosspost(page) {
  const toggle = page.locator(POSTING_STORY_SWITCH_SELECTOR).first();
  if ((await toggle.count().catch(() => 0)) > 0) {
    const disabled =
      (await toggle.getAttribute("disabled").catch(() => null)) !== null ||
      (await toggle.getAttribute("aria-disabled").catch(() => null)) === "true";
    if (disabled) return true;
    if (!(await readToggleChecked(toggle))) return true;
    const label = toggle.locator("xpath=ancestor::label[1]");
    if ((await label.count().catch(() => 0)) > 0) {
      await label.first().click({ timeout: 3000 }).catch(() => {});
      await delay(500);
    }
    if (await readToggleChecked(toggle)) {
      await clickLocator(toggle);
      await delay(500);
    }
    if (await readToggleChecked(toggle)) {
      await toggle.evaluate((el) => el.click()).catch(() => {});
      await delay(500);
    }
    return !(await readToggleChecked(toggle));
  }

  const label = page
    .locator("label")
    .filter({ hasText: STORY_CROSSPOST_TEXT_RE })
    .first();
  if (
    (await label.count().catch(() => 0)) === 0 ||
    !(await label.isVisible().catch(() => false))
  ) {
    return true;
  }

  const fallbackToggle = label
    .locator('input[type="checkbox"], [role="switch"], [role="checkbox"]')
    .first();
  if ((await fallbackToggle.count().catch(() => 0)) === 0) return true;

  if (!(await readToggleChecked(fallbackToggle))) return true;
  await label.click({ timeout: 3000 }).catch(() => {});
  await delay(500);
  if (await readToggleChecked(fallbackToggle)) {
    await fallbackToggle.evaluate((el) => el.click()).catch(() => {});
    await delay(500);
  }
  return !(await readToggleChecked(fallbackToggle));
}

async function waitForPublishButton(page, { timeout = 25000 } = {}) {
  const deadline = Date.now() + timeout;
  let seenDisabled = false;
  do {
    for (const selector of POSTING_SUBMIT_SELECTORS) {
      const button = await findVisible(page, [selector], { timeout: 0 });
      if (!button) continue;
      const enabled = await button.isEnabled().catch(() => false);
      const ariaDisabled = (await button.getAttribute("aria-disabled").catch(() => null)) === "true";
      const className = String(await button.getAttribute("class").catch(() => "") ?? "");
      const busy = /loading/i.test(className);
      if (enabled && !ariaDisabled && !busy) return { button, seenDisabled };
      seenDisabled = true;
    }
    const byText = await findVisible(
      page,
      [page.getByRole("button", { name: PUBLISH_TEXT_RE })],
      { timeout: 0 },
    );
    if (byText) {
      const enabled = await byText.isEnabled().catch(() => false);
      const ariaDisabled = (await byText.getAttribute("aria-disabled").catch(() => null)) === "true";
      const busy =
        (await byText.getAttribute("aria-busy").catch(() => null)) === "true" ||
        /loading/i.test(String((await byText.getAttribute("class").catch(() => "")) ?? ""));
      if (enabled && !ariaDisabled && !busy) return { button: byText, seenDisabled };
      seenDisabled = true;
    }
    if (Date.now() < deadline) await delay(350);
  } while (Date.now() < deadline);
  return { button: null, seenDisabled };
}

function activePostingDialog(page) {
  return page
    .locator(
      '[role="dialog"][aria-modal="true"]:visible, [data-testid="posting_modal_box"]:visible',
    )
    .last();
}

async function readPostingDialogState(page) {
  return page
    .evaluate(() => {
      const dialogs = [
        ...document.querySelectorAll(
          '[role="dialog"][aria-modal="true"], [data-testid="posting_modal_box"]',
        ),
      ].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      const dialog = dialogs[dialogs.length - 1];
      if (!dialog) {
        return { open: false, attached: 0, progress: 0, deleteButtons: 0 };
      }
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const buttons = [...dialog.querySelectorAll('button, [role="button"]')].filter(visible);
      const deleteButtons = buttons.filter((button) =>
        /^(?:Удалить|Delete)$/i.test(String(button.innerText || "").trim()),
      ).length;
      const testIdRemove = dialog.querySelectorAll(
        '[data-testid="posting_attachment_photo_item_remove"], [data-testid="posting_attachment_video_item_remove"]',
      ).length;
      const progress = [
        ...dialog.querySelectorAll(
          'progress, [role="progressbar"], .vkuiProgress, [class*="Progress"]',
        ),
      ].filter(visible).length;
      return {
        open: true,
        attached: Math.max(deleteButtons, testIdRemove),
        progress,
        deleteButtons,
      };
    })
    .catch(() => ({ open: false, attached: 0, progress: 0, deleteButtons: 0 }));
}

// ВКонтакте может автоматически восстановить локальный черновик с уже
// прикреплённой картинкой. Удаляем старые вложения, чтобы не опубликовать
// дубликат вместе с новыми файлами.
async function clearPostingAttachments(page, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout;
  let removed = 0;
  let emptyChecks = 0;
  while (Date.now() < deadline) {
    const state = await readPostingDialogState(page);
    if (!state.open) return removed;
    if (state.deleteButtons === 0) {
      emptyChecks += 1;
      if (emptyChecks >= 3) return removed;
      await delay(200);
      continue;
    }
    emptyChecks = 0;
    const dialog = activePostingDialog(page);
    const deleteButtons = dialog
      .locator('button, [role="button"]')
      .filter({ hasText: /^\s*(?:Удалить|Delete)\s*$/ });
    const button = await findVisible(dialog, [deleteButtons], { timeout: 500 });
    if (!button) {
      await delay(200);
      continue;
    }
    await clickLocator(button);
    removed += 1;
    await delay(400);
  }
  return removed;
}

function inputAcceptsMedia(accept, kind) {
  if (!accept) return true;
  const value = String(accept).toLowerCase();
  if (kind === "video") {
    return /video|mp4|quicktime|webm|avi|mkv|\*/.test(value);
  }
  return /image|jpg|jpeg|png|webp|gif|\*/.test(value);
}

async function findPostingFileInput(page, kind) {
  const dialog = activePostingDialog(page);
  const inputs = dialog.locator('input[type="file"]');
  const count = await inputs.count().catch(() => 0);
  let fallback = null;
  for (let i = 0; i < Math.min(count, 20); i += 1) {
    const input = inputs.nth(i);
    const accept = String((await input.getAttribute("accept").catch(() => "")) ?? "");
    if (!inputAcceptsMedia(accept, kind)) continue;
    if (await input.isVisible().catch(() => false)) return input;
    if (!fallback) fallback = input;
  }
  return fallback;
}

async function waitForPostingUploads(page, expectedTotal, { timeout = 60000 } = {}) {
  const deadline = Date.now() + timeout;
  let stable = 0;
  let last = { open: false, attached: 0, progress: 0 };
  while (Date.now() < deadline) {
    last = await readPostingDialogState(page);
    if (last.open && last.attached >= expectedTotal && last.progress === 0) {
      stable += 1;
      if (stable >= 2) return last;
    } else {
      stable = 0;
    }
    await delay(220);
  }
  throw new PublishError(
    `ВКонтакте не завершил загрузку вложений (готово ${last?.attached ?? 0} из ${expectedTotal}).`,
  );
}

async function attachPostingFiles(page, filePaths, { kind = "image" } = {}) {
  if (!filePaths.length) return { attached: 0, method: "none" };
  const before = await readPostingDialogState(page);
  const input = await findPostingFileInput(page, kind);
  if (!input) {
    throw new PublishError(
      kind === "video"
        ? "Не удалось найти поле для прикрепления видео во ВКонтакте."
        : "Не удалось найти поле для прикрепления фото во ВКонтакте.",
    );
  }
  await input.setInputFiles(filePaths);
  await waitForPostingUploads(page, before.attached + filePaths.length, {
    timeout: kind === "video" ? 300000 : 60000,
  });
  return { attached: filePaths.length, method: "input" };
}

async function publish({ context, text, media = [], targetUrl, jobId }) {
  const images = media.filter((item) => item.kind !== "video").map((item) => item.path);
  const videos = media.filter((item) => item.kind === "video").map((item) => item.path);
  const page = await context.newPage();
  const consoleLog = [];
  page.on("console", (message) => consoleLog.push(`[${message.type()}] ${message.text()}`));
  page.on("pageerror", (error) => consoleLog.push(`[pageerror] ${error.message}`));
  page.setDefaultTimeout(20000);

  try {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await delay(2500);
    await page.keyboard.press("Escape").catch(() => {});

    if (isLoginUrl(page.url())) {
      throw new LoginRequiredError(
        "ВКонтакте просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }

    const hasSession = await hasSessionCookie(context);

    let editor = await findVisible(page, LEGACY_EDITOR_SELECTORS, { timeout: 2500 });
    let newFlow = false;

    if (!editor) {
      editor = await openNewComposer(page);
      newFlow = Boolean(editor);
    }

    if (!editor) {
      const opened = await clickFirst(
        page,
        [
          /^Создать запись$/i,
          /^Новая запись$/i,
          /^Написать запись$/i,
          /^Написать пост$/i,
          /^Создать пост$/i,
          /^Что у вас нового/i,
          /^Добавить запись$/i,
          /^Написать$/i,
        ],
        { timeout: 5000 },
      );

      if (opened) {
        await delay(2000);
        editor = await findVisible(page, LEGACY_EDITOR_SELECTORS, { timeout: 6000 });
      }
    }

    if (!editor) {
      if (!hasSession) {
        throw new LoginRequiredError(
          "ВКонтакте просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
        );
      }
      throw new PublishError(
        "Не удалось открыть редактор записи. Проверьте, что вы вошли как администратор сообщества и ссылка ведёт на его стену.",
      );
    }

    if (newFlow) {
      await clearPostingAttachments(page);

      const postingInput = page.locator(POSTING_INPUT_SELECTOR).first();
      const field = (await postingInput.count().catch(() => 0)) > 0 ? postingInput : editor;

      const filled = await fillPostingText(page, field, text);
      if (!filled.ok) {
        throw new PublishError("Не удалось ввести текст в поле публикации ВКонтакте.");
      }

      if (images.length) {
        await attachPostingFiles(page, images, { kind: "image" });
      }

      if (videos.length) {
        await attachPostingFiles(page, videos, { kind: "video" });
      }

      const next = await waitForNextButton(page, { timeout: 25000 });
      if (!next.enabled) {
        throw new PublishError(
          next.decision?.message ?? describeNextBlocked({
            textLength: next.textLength,
            counter: next.counter,
            createArticleVisible: next.createArticleVisible,
            hasNextButton: next.hasNextButton,
          }),
          {
            stage: "next",
            textLength: next.textLength,
            counter: next.counter,
            createArticleVisible: next.createArticleVisible,
            hasNextButton: next.hasNextButton,
          },
        );
      }

      await clickLocator(next.button);
      await delay(600);

      const settingsOpened = await waitForSettingsScreen(page, { timeout: 15000 });
      if (!settingsOpened) {
        throw new PublishError(
          "После кнопки «Далее» ВКонтакте не открыл экран настроек публикации. Проверьте текст и вложения и попробуйте снова.",
          { stage: "settings" },
        );
      }

      const storyCrosspostOff = await disableStoryCrosspost(page);

      const { button: submitButton, seenDisabled } = await waitForPublishButton(page, {
        timeout: 25000,
      });
      if (!submitButton) {
        throw new PublishError(
          seenDisabled
            ? "Кнопка «Опубликовать» во ВКонтакте появилась, но осталась неактивной. Подождите немного и повторите публикацию."
            : "Не нашёл кнопку «Опубликовать» на экране настроек ВКонтакте.",
          { stage: "submit" },
        );
      }
      await clickLocator(submitButton);

      await confirmPublishIfAsked(page);
      const publishDialog = page.locator(POSTING_MODAL_SELECTOR).last();
      const result = await waitForSuccess(page, {
        editor: publishDialog,
        timeout: 30000,
        minWait: 2000,
      });
      if (!result.ok) {
        throw new PublishError(
          `ВКонтакте не подтвердил публикацию: ${result.message}`,
        );
      }

      await page.close().catch(() => {});
      const warnings = [];
      if (!storyCrosspostOff) {
        warnings.push(
          "Не удалось выключить «Опубликовать в истории»: запись могла попасть и в истории сообщества.",
        );
      }
      return {
        url: targetUrl,
        message: result.message || "Запись опубликована.",
        warnings,
      };
    }

    const fromGroup = await ensureFromGroup(page, {
      directSelectors: ['#posting_from_group', 'input[name="from_group"]'],
      labelRegexes: [/^От имени сообщества$/i, /от имени сообщества/i, /от имени группы/i],
    });

    const filled = await fillEditor(page, text, LEGACY_EDITOR_SELECTORS);
    if (!filled) {
      throw new PublishError("Не удалось ввести текст в поле публикации ВКонтакте.");
    }

    if (images.length) {
      await attachImages(page, images, {
        editor,
        attachRegexes: [
          /^Фото$/i,
          /^Прикрепить$/i,
          /Добавить фото/i,
          /Изображени/i,
          /^Ещё$/i,
        ],
      });
    }

    if (videos.length) {
      await attachVideos(page, videos, {
        editor,
        attachRegexes: [
          /^Прикрепить$/i,
          /^Ещё$/i,
          /^Видео$/i,
          /Добавить видео/i,
        ],
        menuRegexes: [/^Видео$/i, /Добавить видео/i],
        uploadRegexes: [/Загрузить видео/i, /С компьютера/i, /Выбрать файл/i, /Загрузить/i],
      });
    }

    const published = await clickPublish(page, {
      editor,
      publishRegexes: [/^Опубликовать$/i, /^Отправить$/i, /^Запостить$/i, /Опубликовать запись/i],
      directSelectors: ["#posting_submit", ".posting_submit", 'button[type="submit"]'],
    });
    if (!published) {
      throw new PublishError("Не нашёл кнопку «Опубликовать» в редакторе ВКонтакте.");
    }

    await confirmPublishIfAsked(page);
    const result = await waitForSuccess(page, { editor });
    if (!result.ok) {
      throw new PublishError(
        `ВКонтакте не подтвердил публикацию: ${result.message}`,
      );
    }

    await page.close().catch(() => {});
    const warnings = [];
    if (!fromGroup) {
      warnings.push(
        "Не удалось проверить переключатель «От имени сообщества». Убедитесь, что запись опубликована от группы.",
      );
    }
    return {
      url: targetUrl,
      message: result.message || "Запись опубликована.",
      warnings,
    };
  } catch (error) {
    const diagnostics = await captureDiagnostics(page, "vk", jobId, consoleLog);
    if (error.code === "LOGIN_REQUIRED") {
      await page
        .goto("https://vk.com/login", { waitUntil: "domcontentloaded", timeout: 30000 })
        .catch(() => {});
      await page.bringToFront().catch(() => {});
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    if (error instanceof PublishError) {
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    throw new PublishError(`Ошибка публикации во ВКонтакте: ${error.message}`, diagnostics);
  }
}

module.exports = {
  publish,
  checkLogin,
  hasSessionCookie,
  feedLooksLoggedIn,
  findSessionCookie,
  openNewComposer,
  VK_POSTING_SELECTORS,
  POSTING_INPUT_SELECTOR,
  POSTING_NEXT_SELECTOR,
  POSTING_CREATE_ARTICLE_SELECTOR,
  POSTING_SUBMIT_SELECTOR,
  POSTING_STORY_SWITCH_SELECTOR,
  PUBLISH_DIRECT_SELECTORS,
  POSTING_MENU_ITEM_RE,
  parsePostLimitCounter,
  describeNextBlocked,
  decideNextStep,
  waitForNextButton,
  settingsScreenVisible,
  waitForPublishButton,
  readPostingDialogState,
  clearPostingAttachments,
  attachPostingFiles,
  fillPostingText,
  textLooksFilled,
  disableStoryCrosspost,
};
