const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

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

let chromiumPath = "";
try {
  chromiumPath = require("playwright").chromium.executablePath();
} catch {
  chromiumPath = "";
}

if (!chromiumPath || !fs.existsSync(chromiumPath)) {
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

if (process.env.RKCZ_LAUNCHER) {
  console.log(`  Запускаем публикатор ${pkg.version}…`);
}

require("./server.js");
