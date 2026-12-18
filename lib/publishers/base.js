const fs = require("node:fs");
const path = require("node:path");
const paths = require("../paths");

class LoginRequiredError extends Error {
  constructor(message = "Нужно войти в аккаунт. Нажмите «Войти» и попробуйте снова.") {
    super(message);
    this.name = "LoginRequiredError";
    this.code = "LOGIN_REQUIRED";
  }
}

class PublishError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "PublishError";
    this.code = "PUBLISH_ERROR";
    this.details = details;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalize(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isLoginUrl(url) {
  return /login\.vk\.(?:com|ru)|id\.vk\.(?:com|ru)|vk\.(?:com|ru)\/(?:login|auth)|ok\.ru\/(?:login|dk\?st\.cmd=anonymLogin)|login\.ok\.ru|sso\.ok\.ru|web\.max\.ru\/(?:login|auth)|max\.ru\/(?:login|auth)|passport\.yandex|sso\.passport|dzen\.ru\/login/i.test(
    String(url ?? ""),
  );
}

async function assertLoggedIn(page, message) {
  if (isLoginUrl(page.url())) {
    throw new LoginRequiredError(message);
  }
  const password = page.locator('input[type="password"]:visible').first();
  if ((await password.count().catch(() => 0)) > 0) {
    throw new LoginRequiredError(message);
  }
}

async function visibleCount(locator) {
  try {
    const count = await locator.count();
    let visible = 0;
    for (let i = 0; i < Math.min(count, 30); i += 1) {
      if (await locator.nth(i).isVisible().catch(() => false)) visible += 1;
    }
    return visible;
  } catch {
    return 0;
  }
}

async function findVisible(root, selectors, { timeout = 8000, requireEnabled = false } = {}) {
  const deadline = Date.now() + timeout;
  do {
    for (const selector of selectors) {
      const locator = typeof selector === "string" ? root.locator(selector) : selector;
      const count = await locator.count().catch(() => 0);
      for (let i = 0; i < Math.min(count, 12); i += 1) {
        const item = locator.nth(i);
        const visible = await item.isVisible().catch(() => false);
        if (!visible) continue;
        if (requireEnabled && !(await item.isEnabled().catch(() => true))) continue;
        return item;
      }
    }
    if (Date.now() < deadline) await delay(350);
  } while (Date.now() < deadline);
  return null;
}

async function findByText(root, regexes, { timeout = 8000, scope = null } = {}) {
  const container = scope ?? root;
  const deadline = Date.now() + timeout;
  do {
    for (const regex of regexes) {
      for (const role of ["button", "link", "menuitem"]) {
        const byRole = container.getByRole(role, { name: regex });
        const found = await findVisible(container, [byRole], { timeout: 50 });
        if (found) return found;
      }
      const generic = container
        .locator('button, a, [role="button"], [role="menuitem"], input[type="submit"], [tabindex="0"]')
        .filter({ hasText: regex });
      const found = await findVisible(container, [generic], { timeout: 50 });
      if (found) return found;
    }
    if (Date.now() < deadline) await delay(300);
  } while (Date.now() < deadline);
  return null;
}

async function clickLocator(locator) {
  if (!locator) return false;
  try {
    await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await locator.click({ timeout: 6000 });
    return true;
  } catch {
    try {
      await locator.evaluate((el) => el.click());
      return true;
    } catch {
      return false;
    }
  }
}

async function clickFirst(root, regexes, options = {}) {
  const locator = await findByText(root, regexes, options);
  if (!locator) return null;
  const ok = await clickLocator(locator);
  return ok ? locator : null;
}

async function findEditor(page, preferred = [], { timeout = 10000 } = {}) {
  const selectors = [
    ...preferred,
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[role="textbox"]',
    "textarea",
  ];
  const deadline = Date.now() + timeout;
  let best = null;
  let bestArea = 0;

  do {
    for (const selector of selectors) {
      const locator = page.locator(selector);
      const count = await locator.count().catch(() => 0);
      for (let i = 0; i < Math.min(count, 20); i += 1) {
        const item = locator.nth(i);
        if (!(await item.isVisible().catch(() => false))) continue;
        const info = await item
          .evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const label = `${el.getAttribute("placeholder") ?? ""} ${
              el.getAttribute("aria-label") ?? ""
            }`.toLowerCase();
            const disabled =
              el.disabled === true ||
              el.readOnly === true ||
              el.getAttribute("aria-disabled") === "true";
            const hiddenType = el.getAttribute("type") === "hidden";
            const inNav = Boolean(
              el.closest('header, nav, [role="banner"], [role="search"], [role="navigation"]'),
            );
            return {
              area: rect.width * rect.height,
              width: rect.width,
              height: rect.height,
              display: style.display,
              visibility: style.visibility,
              opacity: Number(style.opacity || 1),
              disabled: disabled || hiddenType,
              inNav,
              search: /поиск|search|найти/.test(label),
            };
          })
          .catch(() => null);
        if (!info || info.disabled || info.inNav || info.search) continue;
        if (info.width < 120 || info.height < 24) continue;
        if (info.display === "none" || info.visibility === "hidden" || info.opacity === 0) {
          continue;
        }
        if (info.area > bestArea) {
          best = item;
          bestArea = info.area;
        }
      }
    }
    if (best) return best;
    if (Date.now() < deadline) await delay(350);
  } while (Date.now() < deadline);

  return null;
}

async function fillEditor(page, text, preferred = []) {
  const editor = await findEditor(page, preferred);
  if (!editor) return null;

  await editor.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  await editor.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press("Control+A").catch(() => {});
  await page.keyboard.press("Backspace").catch(() => {});

  let filled = false;
  try {
    await editor.fill(text, { timeout: 5000 });
    filled = true;
  } catch {
    // ниже попробуем ввод с клавиатуры
  }

  let current = await editor
    .evaluate((el) => el.value ?? el.innerText ?? el.textContent ?? "")
    .catch(() => "");
  if (!filled || !normalize(current).includes(normalize(text).slice(0, 24))) {
    await editor.click({ timeout: 5000 }).catch(() => {});
    await page.keyboard.press("Control+A").catch(() => {});
    await page.keyboard.press("Backspace").catch(() => {});
    await page.keyboard.insertText(text).catch(() => {});
    current = await editor
      .evaluate((el) => el.value ?? el.innerText ?? el.textContent ?? "")
      .catch(() => "");
  }

  return { editor, value: current };
}

function acceptAllows(accept, kind) {
  if (!accept) return true;
  const value = accept.toLowerCase();
  if (kind === "image") {
    if (!/image|jpg|jpeg|png|webp|gif|\*/.test(value)) return false;
    if (/video|mp4|quicktime/.test(value) && !/image|\*/.test(value)) return false;
    return true;
  }
  if (kind === "video") {
    if (!/video|mp4|quicktime|webm|avi|mkv|\*/.test(value)) return false;
    if (/image|jpg|jpeg|png|webp|gif/.test(value) && !/video|\*/.test(value)) return false;
    return true;
  }
  return true;
}

async function findFileInput(page, editor = null, kind = "image") {
  const scopes = [];
  if (editor) {
    scopes.push(editor);
    const dialog = editor.locator(
      'xpath=ancestor::*[self::form or @role="dialog" or @aria-modal="true" or contains(@class,"modal") or contains(@class,"Modal") or contains(@class,"popup") or contains(@class,"composer")][1]',
    );
    if ((await dialog.count().catch(() => 0)) > 0) scopes.push(dialog.first());
  }
  const dialogs = page.locator(
    '[role="dialog"], [aria-modal="true"], [data-testid="posting_modal_box"], [class*="modal"], [class*="Modal"], [class*="popup"]',
  );
  const dialogCount = await dialogs.count().catch(() => 0);
  for (let i = 0; i < Math.min(dialogCount, 6); i += 1) {
    const dialog = dialogs.nth(i);
    if (await dialog.isVisible().catch(() => false)) scopes.push(dialog);
  }
  scopes.push(page);

  for (const scope of scopes) {
    const inputs = scope.locator('input[type="file"]');
    const count = await inputs.count().catch(() => 0);
    for (let i = 0; i < Math.min(count, 30); i += 1) {
      const input = inputs.nth(i);
      const accept = (await input.getAttribute("accept").catch(() => "")) ?? "";
      if (!acceptAllows(accept, kind)) continue;
      return input;
    }
  }
  return null;
}

async function setInputFiles(input, filePaths) {
  await input.setInputFiles(filePaths).catch(async () => {
    await input.evaluate((el) => {
      el.style.display = "block";
      el.style.visibility = "visible";
    });
    await input.setInputFiles(filePaths);
  });
}

async function waitForUploads(page, fileCount) {
  const wait = Math.min(9000, 2400 + fileCount * 900);
  await page.waitForTimeout(wait);
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await delay(800);
}

async function waitForVideoUploads(page, fileCount, { timeout = 300000 } = {}) {
  await page.waitForTimeout(4000 + Math.min(8000, fileCount * 1500));
  const deadline = Date.now() + timeout;
  let quietSince = 0;

  while (Date.now() < deadline) {
    const text = normalize(
      await page.locator("body").innerText({ timeout: 4000 }).catch(() => ""),
    ).slice(0, 5000);
    const busy =
      /загружается видео|видео загружается|идёт загрузка|идет загрузка|обработка видео|видео обрабатывается|преобразование видео|uploading|processing video/i.test(
        text,
      );
    if (!busy) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince > 8000) break;
    } else {
      quietSince = 0;
    }
    await delay(2000);
  }

  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await delay(1500);
}

async function confirmVideoDialog(page) {
  const dialogs = page.locator('[role="dialog"], [class*="modal"], [class*="popup"]');
  const count = await dialogs.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    const text = normalize(await dialog.innerText().catch(() => ""));
    if (!/видео/i.test(text)) continue;
    const button = await findByText(
      dialog,
      [/^Добавить$/i, /^Выбрать$/i, /^Прикрепить$/i, /^Готово$/i, /^Сохранить$/i],
      { timeout: 1200 },
    );
    if (button && (await button.isEnabled().catch(() => true))) {
      await clickLocator(button);
      await delay(1500);
      return true;
    }
  }
  return false;
}

async function clickForChooser(page, regexes, timeout = 5000) {
  const chooserPromise = page.waitForEvent("filechooser", { timeout: 9000 }).catch(() => null);
  const button = await clickFirst(page, regexes, { timeout });
  if (!button) {
    await chooserPromise;
    return { button: null, chooser: null };
  }
  return { button, chooser: await chooserPromise };
}

async function waitAfterAttach(page, kind, fileCount) {
  if (kind === "video") {
    await waitForVideoUploads(page, fileCount);
    await confirmVideoDialog(page);
  } else {
    await waitForUploads(page, fileCount);
  }
}

async function attachFiles(page, filePaths, options = {}) {
  const {
    kind = "image",
    editor = null,
    attachRegexes = [],
    menuRegexes = [],
    uploadRegexes = [],
  } = options;
  if (!filePaths.length) return { attached: 0, method: "none" };
  const label = kind === "video" ? "видео" : "изображений";

  let input = await findFileInput(page, editor, kind);
  if (input) {
    await setInputFiles(input, filePaths);
    await waitAfterAttach(page, kind, filePaths.length);
    return { attached: filePaths.length, method: "input" };
  }

  if (!attachRegexes.length) {
    throw new PublishError(
      `Не удалось найти кнопку прикрепления ${label}. Проверьте, что в сообществе разрешены вложения.`,
    );
  }

  const first = await clickForChooser(page, attachRegexes, 5000);
  let chooser = first.chooser;
  let usedMenu = false;

  if (!chooser && first.button && menuRegexes.length) {
    await delay(800);
    const menu = await clickForChooser(page, menuRegexes, 4500);
    chooser = menu.chooser;
    usedMenu = Boolean(menu.button);
    if (!chooser && menu.button) {
      await delay(1000);
      input = await findFileInput(page, null, kind);
      if (input) {
        await setInputFiles(input, filePaths);
        await waitAfterAttach(page, kind, filePaths.length);
        return { attached: filePaths.length, method: "menu-input" };
      }
    }
  }

  if (!chooser && usedMenu && uploadRegexes.length) {
    await delay(800);
    const upload = await clickForChooser(page, uploadRegexes, 4500);
    chooser = upload.chooser;
    if (!chooser && upload.button) {
      await delay(1000);
      input = await findFileInput(page, null, kind);
      if (input) {
        await setInputFiles(input, filePaths);
        await waitAfterAttach(page, kind, filePaths.length);
        return { attached: filePaths.length, method: "upload-input" };
      }
    }
  }

  if (!chooser) {
    throw new PublishError(
      `Браузер не показал окно выбора ${label}. Попробуйте прикрепить ${label} вручную.`,
    );
  }

  await chooser.setFiles(filePaths);
  await waitAfterAttach(page, kind, filePaths.length);
  return { attached: filePaths.length, method: "chooser" };
}

async function attachImages(page, imagePaths, { editor = null, attachRegexes = [] } = {}) {
  return attachFiles(page, imagePaths, {
    kind: "image",
    editor,
    attachRegexes,
    menuRegexes: [/^Фото$/i, /Изображени/i, /С компьютера/i, /Загрузить/i],
    uploadRegexes: [/С компьютера/i, /Загрузить/i, /Выбрать файл/i],
  });
}

async function attachVideos(page, videoPaths, options = {}) {
  return attachFiles(page, videoPaths, { ...options, kind: "video" });
}

async function ensureCheckedByText(page, regexes) {
  for (const regex of regexes) {
    const label = page.getByText(regex, { exact: false }).first();
    if (!(await label.count().catch(() => 0))) continue;
    if (!(await label.isVisible().catch(() => false))) continue;

    const container = label.locator(
      'xpath=ancestor::*[self::label or self::div or self::span][1]',
    );
    const checkbox = container.locator('input[type="checkbox"]').first();
    if ((await checkbox.count().catch(() => 0)) > 0) {
      if (await checkbox.isChecked().catch(() => false)) return true;
      await label.click({ timeout: 3000 }).catch(() => {});
      if (await checkbox.isChecked().catch(() => false)) return true;
      await checkbox.check({ timeout: 3000 }).catch(() => {});
      return checkbox.isChecked().catch(() => false);
    }

    const switchEl = container.locator('[role="switch"]').first();
    if ((await switchEl.count().catch(() => 0)) > 0) {
      const checked = await switchEl.getAttribute("aria-checked").catch(() => null);
      if (checked === "true") return true;
      await switchEl.click({ timeout: 3000 }).catch(() => {});
      return (await switchEl.getAttribute("aria-checked").catch(() => null)) === "true";
    }

    await label.click({ timeout: 3000 }).catch(() => {});
    return true;
  }
  return false;
}

async function ensureFromGroup(page, { editor = null, directSelectors = [], labelRegexes = [] } = {}) {
  for (const selector of directSelectors) {
    const checkbox = page.locator(selector).first();
    if ((await checkbox.count().catch(() => 0)) === 0) continue;
    if (!(await checkbox.isVisible().catch(() => false))) continue;
    if (await checkbox.isChecked().catch(() => false)) return true;
    await checkbox.check({ timeout: 3000 }).catch(() => {});
    if (await checkbox.isChecked().catch(() => false)) return true;
  }

  if (labelRegexes.length) {
    return ensureCheckedByText(page, labelRegexes);
  }
  return false;
}

async function findComposerScope(editor) {
  if (!editor) return null;
  const scope = editor.locator(
    'xpath=ancestor::*[self::form or @role="dialog" or contains(@class,"modal") or contains(@class,"popup") or contains(@class,"composer")][1]',
  );
  if ((await scope.count().catch(() => 0)) > 0) return scope.first();
  return null;
}

async function clickPublish(page, options = {}) {
  const {
    editor = null,
    publishRegexes = [],
    directSelectors = [],
    timeout = 8000,
  } = options;
  const scope = (await findComposerScope(editor)) ?? page;
  const deadline = Date.now() + timeout;

  do {
    for (const selector of directSelectors) {
      const found = await findVisible(scope, [selector], { timeout: 100, requireEnabled: true });
      if (found) {
        if (await clickLocator(found)) return found;
      }
    }

    const found = await findByText(scope, publishRegexes, { timeout: 200 });
    if (found && (await found.isEnabled().catch(() => true))) {
      if (await clickLocator(found)) return found;
    }

    if (Date.now() < deadline) await delay(400);
  } while (Date.now() < deadline);

  return null;
}

async function confirmPublishIfAsked(page) {
  await delay(1200);
  const dialogs = page.locator('[role="dialog"], .modal, .popup, [class*="confirm"]');
  const count = await dialogs.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    const text = normalize(await dialog.innerText().catch(() => ""));
    if (!/уверены|подтверд|опубликовать запись|опубликовать пост|отправить сообщение\?/i.test(text)) {
      continue;
    }
    const button = await findByText(
      dialog,
      [/^Опубликовать$/i, /^Отправить$/i, /^Подтвердить$/i, /^Да$/i, /^ОК$/i],
      { timeout: 1500 },
    );
    if (button) {
      await clickLocator(button);
      await delay(1000);
      return true;
    }
  }
  return false;
}

async function waitForSuccess(page, options = {}) {
  const {
    successRegexes = [/опубликован/i, /опубликовано/i, /отправлено/i, /сообщение отправлено/i],
    errorRegexes = [/не удалось/i, /ошибка/i, /заблокирован/i, /попробуйте ещё раз/i],
    editor = null,
    timeout = 25000,
    minWait = 5000,
  } = options;
  const deadline = Date.now() + timeout;
  let lastText = "";

  while (Date.now() < deadline) {
    const alerts = page.locator(
      '[role="alert"], .toast, .notification, [class*="toast"], [class*="snackbar"], [class*="notice"]',
    );
    const alertCount = await alerts.count().catch(() => 0);
    for (let i = 0; i < Math.min(alertCount, 10); i += 1) {
      const alert = alerts.nth(i);
      if (!(await alert.isVisible().catch(() => false))) continue;
      const text = normalize(await alert.innerText().catch(() => ""));
      if (!text) continue;
      if (errorRegexes.some((regex) => regex.test(text))) {
        return { ok: false, message: text.slice(0, 240) };
      }
      if (successRegexes.some((regex) => regex.test(text))) {
        return { ok: true, message: text.slice(0, 240) };
      }
    }

    if (editor) {
      const stillThere = await editor.isVisible().catch(() => false);
      const editorText = stillThere
        ? normalize(
            await editor.evaluate((el) => el.value ?? el.innerText ?? el.textContent ?? "").catch(() => ""),
          )
        : "";
      if (stillThere && !editorText && Date.now() > deadline - timeout + 6000) {
        return { ok: true, message: "Поле ввода очистилось после отправки." };
      }
      if (!stillThere && Date.now() > deadline - timeout + minWait) {
        return { ok: true, message: "Форма публикации закрылась." };
      }
    }

    lastText = normalize(await page.locator("body").innerText({ timeout: 3000 }).catch(() => ""));
    if (errorRegexes.some((regex) => regex.test(lastText.slice(0, 1200)))) {
      const match = lastText.match(/не удалось[^.]{0,180}|ошибка[^.]{0,180}/i);
      if (match) return { ok: false, message: match[0].slice(0, 240) };
    }

    await delay(700);
  }

  return { ok: false, message: "Не удалось подтвердить, что публикация завершилась." };
}

async function captureDiagnostics(page, platform, jobId, consoleLog = []) {
  const safe = `${platform}-${String(jobId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const png = path.join(paths.diagnostics, `${safe}.png`);
  const html = path.join(paths.diagnostics, `${safe}.html`);
  const txt = path.join(paths.diagnostics, `${safe}.txt`);
  let url = "";
  try {
    url = page.url();
  } catch {
    // страница могла закрыться
  }
  try {
    await page.screenshot({ path: png, fullPage: true, timeout: 15000 });
  } catch {
    // скриншот не обязателен
  }
  try {
    fs.writeFileSync(html, await page.content(), "utf8");
  } catch {
    // html не обязателен
  }
  try {
    const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
    fs.writeFileSync(
      txt,
      `URL: ${url}\nTITLE: ${await page.title().catch(() => "")}\n\n${body.slice(0, 300000)}\n\nCONSOLE:\n${consoleLog
        .slice(-120)
        .join("\n")}`,
      "utf8",
    );
  } catch {
    // текстовый отчёт не обязателен
  }
  return {
    screenshot: fs.existsSync(png) ? `/diagnostics/${safe}.png` : null,
    html: fs.existsSync(html) ? `/diagnostics/${safe}.html` : null,
    url,
  };
}

async function bodyContains(page, regex) {
  const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  return regex.test(text);
}

async function waitForAny(page, selectors, timeout = 10000) {
  return findVisible(page, selectors, { timeout });
}

async function safeGoto(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await delay(1500);
}

module.exports = {
  LoginRequiredError,
  PublishError,
  delay,
  normalize,
  isLoginUrl,
  assertLoggedIn,
  findVisible,
  findByText,
  clickLocator,
  clickFirst,
  findEditor,
  fillEditor,
  findFileInput,
  attachFiles,
  attachImages,
  attachVideos,
  ensureFromGroup,
  clickPublish,
  confirmPublishIfAsked,
  waitForSuccess,
  captureDiagnostics,
  bodyContains,
  waitForAny,
  safeGoto,
  visibleCount,
};
