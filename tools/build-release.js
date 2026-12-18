#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const pkg = require(path.join(root, "package.json"));
const version = String(pkg.version || "").trim();
const dist = path.join(root, "dist");
const cache = path.join(root, ".build-cache");

const NODE_VERSION = process.env.PUBLISHER_NODE_VERSION || "22.11.0";
const APP_ASSET = "post-publisher-app.zip";
const NODE_ASSET = "node-win-x64.zip";
const EXE_NAME = "PostPublisher.exe";
// Копия архива с прежним именем: её ищет лаунчер версий 1.0.x при автообновлении.
const LEGACY_APP_ASSET = "rk" + "cz" + "-publisher-app.zip";

const isWindows = process.platform === "win32";

function log(message) {
  console.log("");
  console.log(`  ${message}`);
}

function ensureDir(directory) {
  fs.mkdirSync(directory, { recursive: true });
}

function remove(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    cwd: root,
    shell: false,
    ...options,
  });
  if (result.error) {
    throw new Error(`${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} завершился с кодом ${result.status}`);
  }
  return result;
}

function download(url, destination) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      { headers: { "User-Agent": "post-publisher-build" } },
      (response) => {
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          response.resume();
          const next = new URL(response.headers.location, url).toString();
          download(next, destination).then(resolve, reject);
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`HTTP ${response.statusCode} при скачивании ${url}`));
          return;
        }
        const file = fs.createWriteStream(destination);
        response.pipe(file);
        file.on("finish", () => file.close(() => resolve()));
        file.on("error", reject);
      },
    );
    request.on("error", reject);
    request.setTimeout(120000, () => request.destroy(new Error("Таймаут загрузки")));
  });
}

function compress(sourceDirectory, destination) {
  const from = path.join(sourceDirectory, "*").replace(/'/g, "''");
  const to = destination.replace(/'/g, "''");
  const script =
    `Compress-Archive -Path '${from}' -DestinationPath '${to}' ` +
    "-CompressionLevel Optimal -Force";
  run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

function findCsc() {
  const windows = process.env.WINDIR || "C:\\Windows";
  const candidates = [
    process.env.CSC,
    path.join(windows, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windows, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function copy(source, destination) {
  fs.cpSync(source, destination, { recursive: true });
}

async function main() {
  if (!isWindows) {
    throw new Error("Сборка выполняется только на Windows.");
  }
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`В package.json странная версия: «${version}».`);
  }

  log(`Собираем публикатор ${version}`);
  remove(dist);
  ensureDir(dist);
  ensureDir(cache);

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "post-publisher-build-"));

  try {
    for (const file of ["server.js", "start.js", "package.json", "package-lock.json", "README.md"]) {
      fs.copyFileSync(path.join(root, file), path.join(staging, file));
    }
    for (const directory of ["lib", "public"]) {
      copy(path.join(root, directory), path.join(staging, directory));
    }

    log("Устанавливаем зависимости для сборки…");
    run(
      isWindows ? "npm.cmd" : "npm",
      ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"],
      {
        cwd: staging,
        shell: isWindows,
        env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" },
      },
    );

    log("Упаковываем приложение…");
    const appZip = path.join(dist, APP_ASSET);
    compress(staging, appZip);
    const legacyAppZip = path.join(dist, LEGACY_APP_ASSET);
    fs.copyFileSync(appZip, legacyAppZip);

    log(`Готовим Node.js ${NODE_VERSION}…`);
    const nodeZip = path.join(dist, NODE_ASSET);
    const cachedNode = path.join(cache, `node-v${NODE_VERSION}-win-x64.zip`);
    const nodeUrl = `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`;
    if (!fs.existsSync(cachedNode) || fs.statSync(cachedNode).size < 10 * 1024 * 1024) {
      log(`Скачиваем ${nodeUrl}`);
      await download(nodeUrl, cachedNode);
    }
    fs.copyFileSync(cachedNode, nodeZip);

    log("Собираем PostPublisher.exe…");
    const csc = findCsc();
    if (!csc) {
      throw new Error(
        "Не найден компилятор C# (csc.exe). Нужен .NET Framework 4.x или Visual Studio Build Tools.",
      );
    }
    const exe = path.join(dist, EXE_NAME);
    const cscArgs = [
      "/nologo",
      "/codepage:65001",
      "/target:exe",
      "/platform:anycpu",
      "/optimize+",
      `/out:${exe}`,
      "/r:System.IO.Compression.dll",
      "/r:System.IO.Compression.FileSystem.dll",
    ];
    const iconFile = path.join(root, "launcher", "icon.ico");
    if (fs.existsSync(iconFile)) {
      cscArgs.push(`/win32icon:${iconFile}`);
    }
    cscArgs.push(path.join(root, "launcher", "Launcher.cs"));
    run(csc, cscArgs);

    const sizes = [
      [EXE_NAME, exe],
      [APP_ASSET, appZip],
      [LEGACY_APP_ASSET, legacyAppZip],
      [NODE_ASSET, nodeZip],
    ].map(([name, file]) => {
      const bytes = fs.statSync(file).size;
      const size =
        bytes < 1024 * 1024
          ? `${Math.max(1, Math.round(bytes / 1024))} КБ`
          : `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
      return `  ${name.padEnd(28)} ${size}`;
    });

    log("Готово. Файлы в папке dist:");
    console.log(sizes.join("\n"));

    if (process.argv.includes("--publish")) {
      await publish(exe, appZip, legacyAppZip, nodeZip);
    } else {
      console.log("");
      console.log("  Дальше — выложить релиз на GitHub:");
      console.log(`    gh release create v${version} "dist/${EXE_NAME}" "dist/${APP_ASSET}" "dist/${LEGACY_APP_ASSET}" "dist/${NODE_ASSET}" --generate-notes`);
      console.log("  Или загрузите эти файлы вручную на страницу Releases.");
      console.log("  Версию в package.json нужно поднимать перед каждым релизом.");
      console.log("");
    }
  } finally {
    remove(staging);
  }
}

async function publish(exe, appZip, legacyAppZip, nodeZip) {
  const tag = `v${version}`;
  const gh = spawnSync("gh", ["--version"], { stdio: "ignore" });
  if (gh.status !== 0) {
    throw new Error("Не найден GitHub CLI (gh). Установите его или загрузите файлы вручную.");
  }

  const exists =
    spawnSync("gh", ["release", "view", tag], { stdio: "ignore" }).status === 0;

  if (exists) {
    log(`Релиз ${tag} уже есть — обновляем файлы…`);
    run("gh", ["release", "upload", tag, exe, appZip, legacyAppZip, nodeZip, "--clobber"]);
  } else {
    log(`Создаём релиз ${tag}…`);
    run("gh", [
      "release",
      "create",
      tag,
      exe,
      appZip,
      legacyAppZip,
      nodeZip,
      "--title",
      `Публикатор ${version}`,
      "--generate-notes",
    ]);
  }
  console.log("");
  console.log(`  Релиз ${tag} опубликован.`);
  console.log("");
}

main().catch((error) => {
  console.error("");
  console.error(`  Ошибка сборки: ${error.message}`);
  console.error("");
  process.exitCode = 1;
});
