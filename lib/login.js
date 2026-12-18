const browser = require("./browser");
const config = require("./config");
const status = require("./status");
const { PLATFORMS } = require("./platforms");
const publishers = require("./publishers");
const { normalize, delay } = require("./publishers/base");

const sessions = new Map();

async function pageLooksLoggedIn(platform, page) {
  const context = page.context();

  // Сначала проверяем сохранённую сессию: окно может остаться на странице входа,
  // хотя cookies уже выданы (например, ВК теперь живёт на vk.ru).
  if (platform === "vk") {
    const result = await publishers.checkLogin("vk", context).catch(() => null);
    if (result?.state === "connected") return result;
  }

  const url = page.url();
  if (/login\.vk\.(?:com|ru)|id\.vk\.(?:com|ru)\/login|passport\.yandex|sso\.passport|ok\.ru\/login|web\.max\.ru\/login/i.test(url)) {
    return { state: "needs_login", message: "Продолжите вход в открывшемся окне." };
  }

  const password = page.locator('input[type="password"]:visible');
  if ((await password.count().catch(() => 0)) > 0) {
    return { state: "needs_login", message: "Введите логин и пароль в открывшемся окне." };
  }

  if (platform === "ok") {
    const cookies = await context.cookies("https://ok.ru").catch(() => []);
    if (
      cookies.some((cookie) => ["AUTHCODE", "VINF", "VID", "videochat"].includes(cookie.name))
    ) {
      return { state: "connected", message: "Вход в Одноклассники выполнен." };
    }
  }

  if (platform === "max") {
    const editor = page.locator('[contenteditable="true"], textarea').first();
    if (await editor.isVisible().catch(() => false)) {
      return { state: "connected", message: "Вход в MAX выполнен." };
    }
    const body = normalize(await page.locator("body").innerText({ timeout: 3000 }).catch(() => ""));
    if (/войти|вход|qr-код|отсканируйте/i.test(body) && !/выйти|профиль|чаты/i.test(body)) {
      return { state: "needs_login", message: "Войдите в MAX в открывшемся окне." };
    }
    if (/чаты|сообщения|контакты|каналы/i.test(body)) {
      return { state: "connected", message: "Вход в MAX выполнен." };
    }
  }

  if (platform === "vk") {
    return { state: "needs_login", message: "Войдите во ВКонтакте в открывшемся окне." };
  }

  if (platform === "dzen") {
    if (
      /login\.vk\.(?:com|ru)|id\.vk\.(?:com|ru)|passport\.yandex|sso\.passport|oauth\.yandex|captcha\.yandex|showcaptcha/i.test(
        url,
      )
    ) {
      return { state: "needs_login", message: "Продолжите вход в Дзен в открывшемся окне." };
    }
    return publishers.checkLogin("dzen", context);
  }

  return { state: "checking", message: "Проверяем вход…" };
}

async function openDzenLogin() {
  const page = await browser.openLoginPage("dzen", PLATFORMS.dzen.loginUrl);
  const loginButton = page.locator('[data-testid="login-button"]:visible').first();
  await loginButton.waitFor({ state: "visible", timeout: 6000 }).catch(() => {});
  if ((await loginButton.count().catch(() => 0)) > 0) {
    await loginButton.click({ timeout: 5000 }).catch(() => {});
    const yandexLink = page.getByRole("link", { name: /Войти через Яндекс ID/i }).first();
    await yandexLink.waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
    if ((await yandexLink.count().catch(() => 0)) > 0) {
      await yandexLink.click({ timeout: 5000 }).catch(() => {});
    }
  }
  return page;
}

async function start(platform, options = {}) {
  if (!PLATFORMS[platform]) throw new Error("Неизвестная площадка");
  const cfg = config.load();
  const meta = PLATFORMS[platform];
  const saved = status.get(platform);
  const switching =
    Boolean(options?.switching) || (saved?.state === "connected" && options?.switching !== false);
  const page =
    platform === "dzen"
      ? await openDzenLogin()
      : await browser.openLoginPage(platform, meta.loginUrl);
  sessions.set(platform, { startedAt: Date.now(), lastState: "checking", switching });
  return { ok: true, state: "checking", switching, url: page.url() };
}

async function poll(platform) {
  if (!PLATFORMS[platform]) throw new Error("Неизвестная площадка");
  const session = sessions.get(platform);
  const switching = session?.switching === true;
  const page = browser.getLoginPage(platform);
  if (!page) {
    const saved = status.get(platform);
    if (switching) {
      sessions.delete(platform);
      await browser.closeLoginBrowser(platform).catch(() => {});
      try {
        const ctx = await browser.ensureContext();
        const result = await publishers.checkLogin(platform, ctx);
        if (result.state === "connected" || result.state === "needs_login") {
          status.set(platform, result.state, result.message);
          return { ...result, switching: true, checkedAt: new Date().toISOString() };
        }
      } catch {
        // при ошибке проверки оставим прежний статус
      }
      return {
        ...(saved?.state === "connected"
          ? saved
          : { state: "needs_login", message: "Окно входа закрыто. Нажмите «Войти», чтобы открыть его снова." }),
        switching: true,
        checkedAt: new Date().toISOString(),
      };
    }
    if (saved.state === "connected") return saved;

    // Пользователь мог закрыть только вкладку входа, оставив браузер открытым.
    // В этом случае cookies уже сохранены — проверяем их, а не просим вход заново.
    if (await browser.isOpen()) {
      try {
        const ctx = await browser.ensureContext();
        const result = await publishers.checkLogin(platform, ctx);
        if (result.state === "connected") {
          status.set(platform, "connected", result.message);
        } else if (result.state === "needs_login") {
          status.set(platform, "needs_login", result.message);
        }
        return { ...result, checkedAt: new Date().toISOString() };
      } catch (error) {
        return {
          state: "unknown",
          message: normalize(error.message).slice(0, 200),
          checkedAt: new Date().toISOString(),
        };
      }
    }

    return {
      state: "needs_login",
      message: "Окно входа закрыто. Нажмите «Войти», чтобы открыть его снова.",
      checkedAt: new Date().toISOString(),
    };
  }

  if (switching) {
    // Пользователь нажал «Сменить»: браузер оставляем открытым, чтобы он мог
    // выйти из старого аккаунта и войти в другой. Старую сессию не считаем
    // завершением входа, иначе окно закроется сразу.
    return {
      state: "checking",
      switching: true,
      message: "Браузер открыт. Смените аккаунт в открытом окне, затем закройте окно браузера.",
      checkedAt: new Date().toISOString(),
    };
  }

  try {
    const result = await pageLooksLoggedIn(platform, page);
    if (result.state === "connected") {
      status.set(platform, "connected", result.message);
      sessions.delete(platform);
      // После успешного входа само окно браузера больше не нужно.
      await browser.closeLoginBrowser(platform).catch(() => {});
    } else if (result.state === "needs_login" && /неверн|ошибк|заблок/i.test(result.message)) {
      status.set(platform, "needs_login", result.message);
    }
    return { ...result, checkedAt: new Date().toISOString() };
  } catch (error) {
    return {
      state: "checking",
      message: normalize(error.message).slice(0, 200),
      checkedAt: new Date().toISOString(),
    };
  }
}

async function check(platform) {
  if (!PLATFORMS[platform]) throw new Error("Неизвестная площадка");
  const page = browser.getLoginPage(platform);
  if (page) return poll(platform);

  const ctx = await browser.ensureContext();
  const result = await publishers.checkLogin(platform, ctx);
  if (result.state === "connected") {
    status.set(platform, "connected", result.message);
  } else if (result.state === "needs_login") {
    status.set(platform, "needs_login", result.message);
  }
  return { ...result, checkedAt: new Date().toISOString() };
}

function markConnected(platform, message = "Публикация выполнена, вход сохранён.") {
  status.set(platform, "connected", message);
}

function markNeedsLogin(platform, message = "Нужно войти в аккаунт.") {
  status.set(platform, "needs_login", message);
}

async function close(platform) {
  await browser.closeLoginBrowser(platform).catch(() => {});
  sessions.delete(platform);
}

async function clearAll() {
  sessions.clear();
  await browser.closeBrowser().catch(() => {});
}

async function waitForConnected(platform, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await poll(platform);
    if (result.state === "connected") return result;
    await delay(2000);
  }
  return { state: "needs_login", message: "Время ожидания входа истекло." };
}

module.exports = {
  start,
  poll,
  check,
  markConnected,
  markNeedsLogin,
  close,
  clearAll,
  waitForConnected,
};
