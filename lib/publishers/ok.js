const {
  LoginRequiredError,
  PublishError,
  delay,
  isLoginUrl,
  findVisible,
  clickFirst,
  clickLocator,
  confirmPublishIfAsked,
  waitForSuccess,
  captureDiagnostics,
  normalize,
} = require("./base");

const EDITOR_SELECTORS = [
  ".posting_itx[contenteditable='true']",
  '[data-module="postingForm/mediaText"]',
  '[class*="posting_itx"][contenteditable="true"]',
  ".posting-form__editor",
  '[data-zone="posting"] [contenteditable="true"]',
  '[class*="posting-form"] [contenteditable="true"]',
];

const COMPOSER_TRIGGERS = [
  "#hook_Block_PostingFormHead .pf-head_itx",
  "#hook_Block_PostingFormHead .pf-head_cnt",
  "a.pf-head_itx_a",
  '[data-l="t,feed.posting.ui.input"]',
];

const DRAFT_DELETE_RE = /^Удалить черновик$/i;

const MEDIA_CLOSE_SELECTORS = [
  'svg[aria-label="block.delete.video"]',
  'svg[aria-label="block.delete.photo"]',
  'svg[aria-label^="block.delete."]',
  ".posting_block_del.js-close-btn",
];

async function hasSessionCookie(context) {
  const cookies = await context.cookies("https://ok.ru").catch(() => []);
  return cookies.some(
    (cookie) =>
      ["AUTHCODE", "VINF", "VID", "videochat"].includes(cookie.name) &&
      String(cookie.value ?? "").trim(),
  );
}

async function openComposer(page) {
  let editor = await findVisible(page, EDITOR_SELECTORS, { timeout: 1500 });
  if (editor) return editor;

  const trigger = await findVisible(page, COMPOSER_TRIGGERS, { timeout: 6000 });
  if (trigger) {
    await clickLocator(trigger);
    await delay(1500);
  }

  editor = await findVisible(page, EDITOR_SELECTORS, { timeout: 3500 });
  if (editor) return editor;

  const opened = await clickFirst(
    page,
    [
      /^Создать новую тему$/i,
      /^Добавить запись$/i,
      /^Создать запись$/i,
      /^Создать тему$/i,
      /^Новая тема$/i,
      /^Добавить тему$/i,
      /^Написать$/i,
      /^Поделиться/i,
      /^Что нового/i,
      /^Опубликовать$/i,
    ],
    { timeout: 4000 },
  );
  if (opened) {
    await delay(1200);
    await clickFirst(page, [/^Запись$/i, /^Тема$/i, /^Текст$/i], { timeout: 1800 });
    await delay(1500);
  }
  return findVisible(page, EDITOR_SELECTORS, { timeout: 6000 });
}

async function composerDialog(editor) {
  if (!editor) return null;
  const dialog = editor.locator('xpath=ancestor::*[@role="dialog"][1]');
  if ((await dialog.count().catch(() => 0)) > 0) return dialog.first();
  return null;
}

async function deleteDraftIfPresent(page) {
  const button = page.getByRole("button", { name: DRAFT_DELETE_RE }).first();
  if ((await button.count().catch(() => 0)) === 0) return false;
  if (!(await button.isVisible().catch(() => false))) return false;
  await clickLocator(button);
  await delay(2500);
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  return true;
}

async function removeAttachedBlocks(editor) {
  const dialog = await composerDialog(editor);
  if (!dialog) return false;
  let removed = false;

  for (let i = 0; i < 8; i += 1) {
    const close = await findVisible(dialog, MEDIA_CLOSE_SELECTORS, { timeout: 100 });
    if (!close) break;
    await clickLocator(close);
    await delay(1200);
    removed = true;
  }
  return removed;
}

async function closeComposer(page) {
  const close = page
    .locator(
      "button.layer_close_button_close-button:visible, .js-mlr-close:visible, .media-layer [aria-label='Закрыть']:visible",
    )
    .first();
  if ((await close.count().catch(() => 0)) === 0) return false;
  await clickLocator(close);
  await delay(2500);
  return true;
}

async function clearOldDraft(page) {
  if (await deleteDraftIfPresent(page)) return true;

  let editor = await findVisible(page, EDITOR_SELECTORS, { timeout: 1500 });
  if (!editor) return false;

  const removed = await removeAttachedBlocks(editor);
  if (!removed) return false;

  await delay(1000);
  if (await deleteDraftIfPresent(page)) return true;

  await closeComposer(page);
  editor = await openComposer(page);
  if (!editor) return false;
  if (await deleteDraftIfPresent(page)) return true;

  // После удаления старого видео или фото кнопка удаления черновика может
  // появиться только после повторного открытия формы.
  await closeComposer(page);
  editor = await openComposer(page);
  if (!editor) return false;
  return deleteDraftIfPresent(page);
}

async function typeIntoEditor(page, editor, text) {
  await editor.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  await editor.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press("Control+A").catch(() => {});
  await page.keyboard.press("Backspace").catch(() => {});
  await delay(250);

  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) await page.keyboard.press("Shift+Enter").catch(() => {});
    if (lines[i]) await page.keyboard.type(lines[i], { delay: 0 });
  }
  await delay(700);

  // ОК иногда не обновляет своё внутреннее состояние после быстрого ввода:
  // текст виден в редакторе, но кнопка «Поделиться» остаётся неактивной.
  // Пробел с последующим Backspace заставляет форму пересчитать текст,
  // не меняя содержимое записи.
  for (let i = 0; i < 3; i += 1) {
    const submit = page.locator("button.posting_submit").first();
    const disabled =
      (await submit.count().catch(() => 0)) > 0 &&
      (await submit.isDisabled().catch(() => false));
    if (!disabled) break;
    await page.keyboard.type(" ", { delay: 0 }).catch(() => {});
    await page.keyboard.press("Backspace").catch(() => {});
    await delay(600);
  }

  return normalize(
    await editor.evaluate((el) => el.innerText ?? el.textContent ?? "").catch(() => ""),
  );
}

async function attachOkImages(page, editor, images) {
  if (!images.length) return;
  const dialog = await composerDialog(editor);
  const button = (dialog ?? page).locator(".js-photos-btn").first();
  if ((await button.count().catch(() => 0)) === 0) {
    throw new PublishError("Не нашёл кнопку «Фото» в редакторе Одноклассников.");
  }

  await clickLocator(button);
  await delay(1800);

  const input = page.locator("input.photo_picker_input-file-input").first();
  if ((await input.count().catch(() => 0)) === 0) {
    throw new PublishError(
      "Не открылось окно выбора фотографий Одноклассников. Попробуйте прикрепить фото вручную.",
    );
  }

  await input.setInputFiles(images);

  // После выбора файла окно выбора закрывается само, а в форме появляется
  // блок фото с надписью «Добавить подпись к фото». Ждём именно этот признак,
  // а не просто сетевую тишину.
  const dialogScope = dialog ?? page.locator('.posting[role="dialog"]');
  const attached = await dialogScope
    .getByText("Добавить подпись к фото", { exact: false })
    .first()
    .waitFor({ state: "visible", timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!attached) {
    throw new PublishError(
      "Фото выбрано, но Одноклассники не показали его в форме публикации. Попробуйте прикрепить фото вручную.",
    );
  }
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await delay(1200);
}

async function waitForOkVideo(page) {
  const deadline = Date.now() + 300000;
  let quietSince = 0;

  while (Date.now() < deadline) {
    const text = normalize(
      await page.locator("body").innerText({ timeout: 4000 }).catch(() => ""),
    ).slice(0, 4000);
    const busy =
      /загружается видео|видео загружается|идёт загрузка|идет загрузка|обработка видео|видео обрабатывается|преобразование видео|uploading|processing video/i.test(
        text,
      );
    const picker = page.locator("input.video-upload-input").first();
    const pickerVisible = await picker.isVisible().catch(() => false);

    if (!busy && !pickerVisible) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince > 6000) break;
    } else {
      quietSince = 0;
    }
    await delay(2000);
  }

  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await delay(1500);
}

async function attachOkVideos(page, editor, videos) {
  for (const videoPath of videos) {
    const dialog = await composerDialog(editor);
    const button = (dialog ?? page).locator(".js-video-btn").first();
    if ((await button.count().catch(() => 0)) === 0) {
      throw new PublishError("Не нашёл кнопку «Видео» в редакторе Одноклассников.");
    }

    await clickLocator(button);
    await delay(1800);

    const input = page.locator("input.video-upload-input").first();
    if ((await input.count().catch(() => 0)) === 0) {
      throw new PublishError(
        "Не открылось окно загрузки видео Одноклассников. Попробуйте прикрепить видео вручную.",
      );
    }

    await input.setInputFiles(videoPath);
    await waitForOkVideo(page);
  }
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
    await delay(3500);

    if (isLoginUrl(page.url())) {
      throw new LoginRequiredError(
        "Одноклассники просят войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }

    const hasSession = await hasSessionCookie(context);
    let editor = await openComposer(page);

    if (!editor) {
      if (!hasSession) {
        throw new LoginRequiredError(
          "Одноклассники просят войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
        );
      }
      throw new PublishError(
        "Не удалось открыть форму создания записи. Проверьте, что ссылка ведёт на стену группы, а аккаунт состоит в ней администратором.",
      );
    }

    // В ОК форма может открыть старый черновик (иногда с фото или видео).
    // Для нового поста всегда начинаем с чистой формы, иначе к тексту
    // прилипнет содержимое прошлой неудачной публикации.
    if (await clearOldDraft(page)) {
      await delay(1000);
      editor = await openComposer(page);
      if (!editor) {
        throw new PublishError(
          "Не удалось открыть чистую форму публикации Одноклассников после удаления старого черновика.",
        );
      }
    }

    const typed = await typeIntoEditor(page, editor, text);
    if (!typed || !typed.includes(normalize(text).slice(0, 20))) {
      throw new PublishError("Не удалось ввести текст в поле публикации Одноклассников.");
    }

    if (images.length) {
      await attachOkImages(page, editor, images);
    }

    if (videos.length) {
      await attachOkVideos(page, editor, videos);
    }

    const submit = await findVisible(
      page,
      ["button.posting_submit", ".posting_submit", 'button[data-action="submit"]'],
      { timeout: 8000, requireEnabled: true },
    );
    if (!submit) {
      throw new PublishError(
        "Кнопка «Поделиться» в редакторе Одноклассников осталась неактивной. Проверьте текст записи и права в группе.",
      );
    }

    if (!(await clickLocator(submit))) {
      throw new PublishError("Не нашёл кнопку «Поделиться» в редакторе Одноклассников.");
    }

    await confirmPublishIfAsked(page);
    const result = await waitForSuccess(page, {
      editor,
      timeout: 25000,
      successRegexes: [/опубликован/i, /запись опубликована/i, /тема создана/i],
    });
    if (!result.ok) {
      throw new PublishError(
        `Одноклассники не подтвердили публикацию: ${result.message}`,
      );
    }

    await page.close().catch(() => {});
    return { url: targetUrl, message: result.message || "Запись опубликована." };
  } catch (error) {
    const diagnostics = await captureDiagnostics(page, "ok", jobId, consoleLog);
    if (error.code === "LOGIN_REQUIRED") {
      await page
        .goto("https://ok.ru/", { waitUntil: "domcontentloaded", timeout: 30000 })
        .catch(() => {});
      await page.bringToFront().catch(() => {});
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    if (error instanceof PublishError) {
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    throw new PublishError(`Ошибка публикации в Одноклассниках: ${error.message}`, diagnostics);
  }
}

module.exports = { publish };
