const {
  LoginRequiredError,
  PublishError,
  delay,
  isLoginUrl,
  findEditor,
  fillEditor,
  attachImages,
  attachVideos,
  clickFirst,
  clickLocator,
  waitForSuccess,
  captureDiagnostics,
  bodyContains,
  normalize,
  findVisible,
} = require("./base");

async function pressSend(page, editor) {
  const sendSelectors = [
    'button[aria-label="Отправить"]',
    'button[aria-label*="Отправить"]',
    'button[aria-label*="Send"]',
    'button[title*="Отправить"]',
    '[data-testid*="send"]',
  ];
  for (const selector of sendSelectors) {
    const button = await findVisible(page, [selector], { timeout: 1200, requireEnabled: true });
    if (button) {
      if (await clickLocator(button)) return "button";
    }
  }

  await editor.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press("Enter").catch(() => {});
  return "enter";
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
    await delay(4500);

    if (/\/join\//i.test(page.url())) {
      const goChannel = page.getByRole("link", { name: /Перейти в канал/i }).first();
      if (
        (await goChannel.count().catch(() => 0)) > 0 &&
        (await goChannel.isVisible().catch(() => false))
      ) {
        await clickLocator(goChannel);
        await delay(4500);
      }
    }

    if (isLoginUrl(page.url())) {
      throw new LoginRequiredError(
        "MAX просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }

    let editor = await findVisible(
      page,
      [
        '[contenteditable="true"][aria-label*="Сообщение"]',
        '[contenteditable="true"][data-placeholder*="Сообщение"]',
        'textarea[placeholder*="Сообщение"]',
        '[contenteditable="true"]',
        '[role="textbox"]',
      ],
      { timeout: 12000 },
    );

    if (!editor) {
      const loginScreen = await bodyContains(page, /войти|вход в max|отсканируйте qr/i);
      if (loginScreen) {
        throw new LoginRequiredError(
          "MAX просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
        );
      }
      throw new PublishError(
        "Не удалось найти поле сообщения. Убедитесь, что ссылка ведёт на канал MAX, где вы можете публиковать сообщения.",
      );
    }

    const filled = await fillEditor(page, text, [
      '[contenteditable="true"][aria-label*="Сообщение"]',
      '[contenteditable="true"]',
    ]);
    if (!filled) {
      throw new PublishError("Не удалось ввести текст в поле сообщения MAX.");
    }

    if (images.length) {
      await attachImages(page, images, {
        editor,
        attachRegexes: [
          /Прикрепить/i,
          /^Файл$/i,
          /^Фото$/i,
          /Изображени/i,
          /^Ещё$/i,
        ],
      });
    }

    if (videos.length) {
      await attachVideos(page, videos, {
        editor,
        attachRegexes: [/Прикрепить/i, /^Файл$/i, /^Видео$/i, /^Ещё$/i],
        menuRegexes: [/^Видео$/i, /^Файл$/i],
        uploadRegexes: [/Загрузить/i, /Выбрать файл/i, /С компьютера/i],
      });
    }

    const editorText = normalize(
      await editor.evaluate((el) => el.value ?? el.innerText ?? el.textContent ?? "").catch(() => ""),
    );
    if (!editorText && !media.length) {
      throw new PublishError("Текст исчез из поля ввода MAX до отправки.");
    }

    await pressSend(page, editor);

    const result = await waitForSuccess(page, {
      editor,
      successRegexes: [/сообщение отправлено/i, /отправлено/i, /опубликовано/i],
      timeout: 18000,
    });
    if (!result.ok) {
      throw new PublishError(`MAX не подтвердил отправку: ${result.message}`);
    }

    const finalUrl = /^https:\/\/web\.max\.ru\//i.test(page.url()) ? page.url() : targetUrl;
    await page.close().catch(() => {});
    return { url: finalUrl, message: result.message || "Сообщение отправлено в MAX." };
  } catch (error) {
    const diagnostics = await captureDiagnostics(page, "max", jobId, consoleLog);
    if (error.code === "LOGIN_REQUIRED") {
      await page
        .goto("https://web.max.ru/", { waitUntil: "domcontentloaded", timeout: 30000 })
        .catch(() => {});
      await page.bringToFront().catch(() => {});
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    if (error instanceof PublishError) {
      error.details = { ...(error.details ?? {}), ...diagnostics };
      throw error;
    }
    throw new PublishError(`Ошибка публикации в MAX: ${error.message}`, diagnostics);
  }
}

module.exports = { publish };
