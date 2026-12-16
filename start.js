const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = __dirname;
process.chdir(root);

function run(command, failureMessage) {
  const result = spawnSync(command, {
    shell: true,
    stdio: "inherit",
    cwd: root,
    windowsHide: false,
  });
  if (result.error) {
    console.error(`\n  ${failureMessage}\n  ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`\n  ${failureMessage}\n`);
    process.exit(result.status ?? 1);
  }
}

function hasPackage(name) {
  return fs.existsSync(path.join(root, "node_modules", name, "package.json"));
}

if (!hasPackage("express") || !hasPackage("playwright") || !hasPackage("multer")) {
  console.log("");
  console.log("  Первый запуск: устанавливаем зависимости. Это займёт пару минут…");
  run(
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
  run(
    "npx playwright install chromium",
    "Не удалось скачать браузер. Проверьте подключение к интернету и запустите снова.",
  );
}

require("./server.js");
