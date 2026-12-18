const {
  LoginRequiredError,
  PublishError,
  delay,
  isLoginUrl,
  fillEditor,
  clickLocator,
  waitForSuccess,
  captureDiagnostics,
  bodyContains,
  normalize,
  findVisible,
} = require("./base");

const MAX_ATTACH_BUTTON_SELECTORS = [
  'button[aria-label="Загрузить файл"]',
  'button[aria-label*="Загрузить файл"]',
  'button[aria-label*="Прикрепить"]',
  'button[aria-label*="Attach file"]',
  'button[title*="Загрузить файл"]',
];

async function pressSend(page, editor) {
  const sendSelectors = [
    'button[aria-label="Отправить"]',
    'button[aria-label*="Отправить"]',
    'button[aria-label*="Send"]',
    'button[title*="Отправить"]',
    '[data-testid*="send"]',
  ];
  const button = await findVisible(page, sendSelectors, {
    timeout: 5000,
    requireEnabled: true,
  });
  if (button && (await clickLocator(button))) return "button";

  await editor.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press("Enter").catch(() => {});
  return "enter";
}

async function countMaxAttachments(page) {
  return page
    .evaluate(() => {
      const items = [
        ...document.querySelectorAll(
          'div.attaches div.attach[role="listitem"], div[role="list"][aria-label="Вложения сообщения"] div.attach[role="listitem"]',
        ),
      ].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      const progress = items.filter((el) => el.querySelector(".progress")).length;
      const errors = items.filter((el) => el.querySelector(".error")).length;
      return { count: items.length, progress, errors };
    })
    .catch(() => ({ count: 0, progress: 0, errors: 0 }));
}

async function waitForMaxAttachments(page, expectedTotal, { timeout = 60000 } = {}) {
  const deadline = Date.now() + timeout;
  let stable = 0;
  let last = { count: 0, progress: 0, errors: 0 };
  do {
    last = await countMaxAttachments(page);
    if (last.errors > 0) {
      throw new PublishError(
        "MAX не смог загрузить вложение. Проверьте формат и размер файла.",
      );
    }
    if (last.count >= expectedTotal && last.progress === 0) {
      stable += 1;
      if (stable >= 2) return last;
    } else {
      stable = 0;
    }
    if (Date.now() < deadline) await delay(450);
  } while (Date.now() < deadline);
  throw new PublishError(
    `MAX не завершил загрузку вложений (готово ${last.count} из ${expectedTotal}).`,
  );
}

async function findMaxChooserInput(page) {
  const inputs = page.locator('input[type="file"]');
  const count = await inputs.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 20); i += 1) {
    const input = inputs.nth(i);
    const accept = String((await input.getAttribute("accept").catch(() => "")) ?? "");
    if (/image\/|video\//i.test(accept)) return input;
  }
  return null;
}

async function waitMaxMenuItem(page, regex, timeout = 3000) {
  const deadline = Date.now() + timeout;
  do {
    const candidates = [
      page.getByRole("button", { name: regex }),
      page.getByRole("menuitem", { name: regex }),
      page.getByText(regex, { exact: true }),
    ];
    for (const locator of candidates) {
      const found = await findVisible(page, [locator], { timeout: 0 });
      if (found) return found;
    }
    if (Date.now() < deadline) await delay(200);
  } while (Date.now() < deadline);
  return null;
}

// В MAX скрытый input[type=file] без accept бесполезен, пока не нажата кнопка
// «Загрузить файл» и пункт меню «Фото или видео»/«Файл»: именно обработчик пункта
// меню назначает onchange и открывает выбор файла. Поэтому идём через меню и
// ждём, пока вложения реально загрузятся в композер.
async function attachMaxFiles(page, filePaths, { kind = "image" } = {}) {
  if (!filePaths.length) return { attached: 0, method: "none" };
  const label = kind === "video" ? "видео" : "изображений";
  const before = await countMaxAttachments(page);

  const attachSelectors = [
    ...MAX_ATTACH_BUTTON_SELECTORS,
    page.getByRole("button", { name: /Загрузить файл|Прикрепить файл|Attach file/i }),
  ];

  let attached = false;
  for (let attempt = 0; attempt < 2 && !attached; attempt += 1) {
    const attachButton = await findVisible(page, attachSelectors, {
      timeout: attempt === 0 ? 8000 : 2000,
    });
    if (!attachButton) break;
    await clickLocator(attachButton);
    await delay(500);

    const menuRegex =
      attempt === 0
        ? /^(?:Фото или видео|Photo or video)$/i
        : /^(?:Файл|File)$/i;
    const item = await waitMaxMenuItem(page, menuRegex, 3000);
    if (!item) continue;

    const chooserPromise = page
      .waitForEvent("filechooser", { timeout: 6000 })
      .catch(() => null);
    await clickLocator(item);
    const chooser = await chooserPromise;
    if (chooser) {
      await chooser.setFiles(filePaths);
      attached = true;
      break;
    }

    // Если событие filechooser не пришло, пробуем заполнить уже подготовленный
    // скрытый input (после клика по пункту меню у него назначен onchange).
    await delay(300);
    const input = await findMaxChooserInput(page);
    if (input) {
      await input.setInputFiles(filePaths);
      attached = true;
      break;
    }
  }

  if (!attached) {
    throw new PublishError(
      `Не удалось прикрепить ${label} в MAX: окно выбора файла не открылось.`,
    );
  }

  await waitForMaxAttachments(page, before.count + filePaths.length, {
    timeout: kind === "video" ? 300000 : 60000,
  });
  return { attached: filePaths.length, method: "menu" };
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
      await attachMaxFiles(page, images, { kind: "image" });
    }

    if (videos.length) {
      await attachMaxFiles(page, videos, { kind: "video" });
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
