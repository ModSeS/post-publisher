const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const paths = require("./paths");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36";

let context = null;
let launchPromise = null;
let contextHeadless = null;
const loginPages = new Map();

function defaultHeadless() {
  // Публикация по умолчанию идёт без видимого окна.
  // HEADLESS=0 показывает браузер всегда — удобно для отладки.
  return process.env.HEADLESS !== "0";
}

function removeStaleLock() {
  for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile"]) {
    try {
      fs.rmSync(path.join(paths.profile, name), { force: true });
    } catch {
      // файл может быть занят — ничего страшного
    }
  }
}

async function launch(headless) {
  const args = [
    "--start-maximized",
    "--disable-blink-features=AutomationControlled",
    "--no-default-browser-check",
    "--no-first-run",
    "--disable-features=Translate,OptimizationHints",
  ];
  if (headless) {
    // В скрытом режиме нет «развёрнутого» окна — задаём обычный размер,
    // чтобы площадки открывали полную версию сайта, а не мобильную.
    args.push("--window-size=1440,900");
  }
  return chromium.launchPersistentContext(paths.profile, {
    headless,
    viewport: null,
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    userAgent: USER_AGENT,
    acceptDownloads: true,
    ignoreDefaultArgs: ["--enable-automation"],
    args,
  });
}

async function closeContext() {
  const current = context;
  context = null;
  contextHeadless = null;
  loginPages.clear();
  if (current) await current.close().catch(() => {});
}

async function ensureContext({ headless = defaultHeadless() } = {}) {
  // Дожидаемся текущего запуска, чтобы не открыть два окна одновременно.
  if (launchPromise) {
    await launchPromise.catch(() => {});
  }

  if (context) {
    let usable = contextHeadless === headless;
    try {
      // Если окно закрыли руками, Playwright уже помечает контекст закрытым.
      usable = usable && context.pages().some((page) => !page.isClosed());
    } catch {
      usable = false;
    }
    if (usable) return context;

    // Режим изменился (скрытая публикация ↔ видимый вход) или окно закрыто.
    await closeContext();
  }

  if (!launchPromise) {
    launchPromise = (async () => {
      let ctx;
      try {
        ctx = await launch(headless);
      } catch (error) {
        if (/ProcessSingleton|SingletonLock|profile.*in use|already in use/i.test(String(error))) {
          removeStaleLock();
          ctx = await launch(headless);
        } else {
          throw new Error(
            `Не удалось открыть окно браузера. ${error.message || error}`,
          );
        }
      }

      ctx.setDefaultTimeout(20000);
      ctx.setDefaultNavigationTimeout(60000);

      await ctx.addInitScript(() => {
        try {
          Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        } catch {
          // некоторые браузерные сборки не дают переопределить свойство
        }
        if (!window.chrome) window.chrome = { runtime: {} };
      });

      ctx.on("close", () => {
        context = null;
        contextHeadless = null;
        loginPages.clear();
      });

      context = ctx;
      contextHeadless = headless;
      return ctx;
    })().finally(() => {
      launchPromise = null;
    });
  }

  return launchPromise;
}

async function newPage(url, { bringToFront = true } = {}) {
  const ctx = await ensureContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  if (url) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  }
  if (bringToFront) {
    await page.bringToFront().catch(() => {});
  }
  return page;
}

function isBlankPage(page) {
  try {
    const url = page.url();
    return (
      !url ||
      url === "about:blank" ||
      url === "chrome://newtab" ||
      url === "chrome://newtab/"
    );
  } catch {
    return false;
  }
}

async function openLoginPage(platform, url) {
  // Для входа нужно видимое окно, поэтому временно переключаемся в обычный режим.
  const ctx = await ensureContext({ headless: false });
  const existing = loginPages.get(platform);
  if (existing && !existing.isClosed()) {
    await existing.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await existing.bringToFront().catch(() => {});
    return existing;
  }

  const pages = ctx.pages().filter((item) => !item.isClosed());
  const blankPages = pages.filter(isBlankPage);
  // Используем стартовую пустую вкладку, чтобы не открывать лишнюю about:blank.
  const page = blankPages[0] ?? (await ctx.newPage());
  for (const extra of blankPages.slice(1)) {
    await extra.close().catch(() => {});
  }
  page.setDefaultTimeout(20000);
  page.on("close", () => loginPages.delete(platform));
  loginPages.set(platform, page);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  await page.bringToFront().catch(() => {});
  return page;
}

function getLoginPage(platform) {
  const page = loginPages.get(platform);
  if (!page || page.isClosed()) {
    loginPages.delete(platform);
    return null;
  }
  return page;
}

function closeLoginPage(platform) {
  const page = getLoginPage(platform);
  loginPages.delete(platform);
  if (page) page.close().catch(() => {});
}

async function closeLoginBrowser(platform) {
  const page = getLoginPage(platform);
  loginPages.delete(platform);
  if (page && !page.isClosed()) {
    await page.close().catch(() => {});
  }
  // Видимое окно используется только для входа: после входа или отмены
  // закрываем весь контекст, чтобы не оставалось окно с about:blank.
  if (context && contextHeadless === false) {
    await closeContext();
  }
}

async function closePage(page) {
  if (page && !page.isClosed()) {
    await page.close().catch(() => {});
  }
}

async function getCookies(urls) {
  const ctx = await ensureContext();
  return ctx.cookies(urls);
}

async function closeBrowser() {
  await closeContext();
}

async function isOpen() {
  if (!context) return false;
  try {
    return context.pages().some((page) => !page.isClosed());
  } catch {
    return false;
  }
}

module.exports = {
  USER_AGENT,
  ensureContext,
  newPage,
  openLoginPage,
  getLoginPage,
  closeLoginPage,
  closeLoginBrowser,
  closePage,
  getCookies,
  closeBrowser,
  isOpen,
};
