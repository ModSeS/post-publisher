const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const paths = require("./paths");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36";

let context = null;
let launchPromise = null;
const loginPages = new Map();

function removeStaleLock() {
  for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile"]) {
    try {
      fs.rmSync(path.join(paths.profile, name), { force: true });
    } catch {
      // файл может быть занят — ничего страшного
    }
  }
}

async function launch() {
  return chromium.launchPersistentContext(paths.profile, {
    headless: process.env.HEADLESS === "1",
    viewport: null,
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    userAgent: USER_AGENT,
    acceptDownloads: true,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--start-maximized",
      "--disable-blink-features=AutomationControlled",
      "--no-default-browser-check",
      "--no-first-run",
      "--disable-features=Translate,OptimizationHints",
    ],
  });
}

async function ensureContext() {
  if (context) {
    try {
      // Если окно закрыли руками, Playwright уже помечает контекст закрытым.
      if (context.pages().some((page) => !page.isClosed())) return context;
      await context.close().catch(() => {});
    } catch {
      // контекст уже недоступен
    }
    context = null;
  }

  if (!launchPromise) {
    launchPromise = (async () => {
      let ctx;
      try {
        ctx = await launch();
      } catch (error) {
        if (/ProcessSingleton|SingletonLock|profile.*in use|already in use/i.test(String(error))) {
          removeStaleLock();
          ctx = await launch();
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
        loginPages.clear();
      });

      context = ctx;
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

async function openLoginPage(platform, url) {
  const ctx = await ensureContext();
  const existing = loginPages.get(platform);
  if (existing && !existing.isClosed()) {
    await existing.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await existing.bringToFront().catch(() => {});
    return existing;
  }

  const page = await ctx.newPage();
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
  if (!context) return;
  const current = context;
  context = null;
  loginPages.clear();
  await current.close().catch(() => {});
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
  closePage,
  getCookies,
  closeBrowser,
  isOpen,
};
