const {
  LoginRequiredError,
  PublishError,
  delay,
  isLoginUrl,
  assertLoggedIn,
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
  normalize,
  clickLocator,
  attachFiles,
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

let feedCheck = { at: 0, result: null };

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

async function findNewEditor(page, timeout = 8000) {
  return findVisible(
    page,
    [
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
      await delay(2500);
      editor = await findNewEditor(page, 8000);
      debug("editor after item", Boolean(editor));
      if (editor) return editor;
    } else {
      debug("item not found", String(label));
    }
  }

  return findNewEditor(page, 3000);
}

async function clickNext(page) {
  const next = await findVisible(
    page,
    [page.getByRole("button", { name: /^Далее$/i })],
    { timeout: 5000, requireEnabled: true },
  );
  if (!next) return false;
  await clickLocator(next);
  await delay(2000);
  return true;
}

async function disableStoryCrosspost(page) {
  const label = page
    .locator("label")
    .filter({ hasText: /Опубликовать в\s*истории/i })
    .first();
  if (
    (await label.count().catch(() => 0)) === 0 ||
    !(await label.isVisible().catch(() => false))
  ) {
    return true;
  }

  const toggle = label
    .locator('input[type="checkbox"], [role="switch"], [role="checkbox"]')
    .first();
  if ((await toggle.count().catch(() => 0)) === 0) return true;

  const readChecked = async () => {
    const byProperty = await toggle.isChecked().catch(() => null);
    if (byProperty !== null) return byProperty;
    return (await toggle.getAttribute("aria-checked").catch(() => "false")) === "true";
  };

  if (!(await readChecked())) return true;
  await clickLocator(toggle);
  await delay(500);
  if (await readChecked()) {
    await label.click({ timeout: 3000 }).catch(() => {});
    await delay(500);
  }
  return !(await readChecked());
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

    let fromGroup = false;
    if (!newFlow) {
      fromGroup = await ensureFromGroup(page, {
        directSelectors: ['#posting_from_group', 'input[name="from_group"]'],
        labelRegexes: [/^От имени сообщества$/i, /от имени сообщества/i, /от имени группы/i],
      });
    }

    const filled = await fillEditor(
      page,
      text,
      newFlow ? [NEW_EDITOR_SELECTOR, ...LEGACY_EDITOR_SELECTORS] : LEGACY_EDITOR_SELECTORS,
    );
    if (!filled) {
      throw new PublishError("Не удалось ввести текст в поле публикации ВКонтакте.");
    }

    if (images.length) {
      if (newFlow) {
        await attachFiles(page, images, {
          kind: "image",
          editor,
          attachRegexes: [/Загрузить с устройства/i, /Добавьте фото/i, /^Фото$/i],
        });
      } else {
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
    }

    if (videos.length) {
      if (newFlow) {
        await attachFiles(page, videos, {
          kind: "video",
          editor,
          attachRegexes: [/Загрузить с устройства/i, /Добавьте фото/i],
        });
      } else {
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
    }

    let advanced = false;
    let storyCrosspostOff = true;
    if (newFlow) {
      advanced = await clickNext(page);
      if (advanced) storyCrosspostOff = await disableStoryCrosspost(page);
    }

    let published;
    if (newFlow || advanced) {
      published = await clickFirst(page, [/^Опубликовать$/i], { timeout: 15000 });
    } else {
      published = await clickPublish(page, {
        editor,
        publishRegexes: [/^Опубликовать$/i, /^Отправить$/i, /^Запостить$/i, /Опубликовать запись/i],
        directSelectors: ["#posting_submit", ".posting_submit", 'button[type="submit"]'],
      });
    }
    if (!published) {
      throw new PublishError(
        "Не нашёл кнопку «Опубликовать» в редакторе ВКонтакте.",
      );
    }

    await confirmPublishIfAsked(page);
    const publishDialog = newFlow
      ? page.locator('[role="dialog"]').filter({ hasText: /Новый пост|Опубликовать/ }).last()
      : editor;
    const result = await waitForSuccess(page, { editor: publishDialog });
    if (!result.ok) {
      throw new PublishError(
        `ВКонтакте не подтвердил публикацию: ${result.message}`,
      );
    }

    await page.close().catch(() => {});
    const warnings = [];
    if (!newFlow && !fromGroup) {
      warnings.push(
        "Не удалось проверить переключатель «От имени сообщества». Убедитесь, что запись опубликована от группы.",
      );
    }
    if (newFlow && advanced && !storyCrosspostOff) {
      warnings.push(
        "Не удалось выключить «Опубликовать в истории»: запись могла попасть и в истории сообщества.",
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
};
