const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { envValue } = require("./lib/env");

const root = __dirname;
process.chdir(root);

const pkg = require("./package.json");

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

function run(command, args, failureMessage) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    cwd: root,
    windowsHide: false,
  });
  if (result.error) {
    fail(`${failureMessage}\n  ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(failureMessage);
  }
}

function runShell(command, failureMessage) {
  const result = spawnSync(command, {
    shell: true,
    stdio: "inherit",
    cwd: root,
    windowsHide: false,
  });
  if (result.error) {
    fail(`${failureMessage}\n  ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(failureMessage);
  }
}

function hasPackage(name) {
  return fs.existsSync(path.join(root, "node_modules", name, "package.json"));
}

if (!hasPackage("express") || !hasPackage("playwright") || !hasPackage("multer")) {
  console.log("");
  console.log("  Первый запуск: устанавливаем зависимости. Это займёт пару минут…");
  runShell(
    "npm install --no-audit --no-fund",
    "Не удалось установить зависимости. Проверьте подключение к интернету и запустите снова.",
  );
}

function browsersRoot() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    return process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "ms-playwright");
  }
  return "";
}

// Публикация идёт в headless-режиме, для него нужен отдельный Chrome Headless Shell.
function headlessShellRevision() {
  try {
    const file = path.join(root, "node_modules", "playwright-core", "browsers.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const entry = (data.browsers || []).find(
      (item) => item.name === "chromium-headless-shell",
    );
    return entry ? String(entry.revision) : "";
  } catch {
    return "";
  }
}

function findHeadlessShell() {
  const base = browsersRoot();
  if (!base) return "";

  let names = [];
  const revision = headlessShellRevision();
  if (revision) {
    names = [`chromium_headless_shell-${revision}`];
  } else {
    try {
      names = fs
        .readdirSync(base)
        .filter((entry) => entry.startsWith("chromium_headless_shell-"));
    } catch {
      return "";
    }
  }

  for (const name of names) {
    for (const folder of ["chrome-headless-shell-win64", "chrome-headless-shell-win32"]) {
      const candidate = path.join(base, name, folder, "chrome-headless-shell.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "";
}

let chromiumPath = "";
try {
  chromiumPath = require("playwright").chromium.executablePath();
} catch {
  chromiumPath = "";
}

const needsChromium = !chromiumPath || !fs.existsSync(chromiumPath);
const needsHeadlessShell = !findHeadlessShell();

if (needsChromium || needsHeadlessShell) {
  console.log("");
  console.log("  Готовим браузер для входа на площадки. Это займёт несколько минут…");
  const cli = path.join(root, "node_modules", "playwright", "cli.js");
  if (fs.existsSync(cli)) {
    run(
      process.execPath,
      [cli, "install", "chromium"],
      "Не удалось скачать браузер. Проверьте подключение к интернету и запустите снова.",
    );
  } else {
    runShell(
      "npx playwright install chromium",
      "Не удалось скачать браузер. Проверьте подключение к интернету и запустите снова.",
    );
  }
}

if (envValue("PUBLISHER_LAUNCHER")) {
  console.log(`  Запускаем публикатор ${pkg.version}…`);
}

require("./server.js");
