const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const express = require("express");
const multer = require("multer");

const paths = require("./lib/paths");
const config = require("./lib/config");
const status = require("./lib/status");
const history = require("./lib/history");
const jobs = require("./lib/jobs");
const login = require("./lib/login");
const browser = require("./lib/browser");
const updater = require("./lib/updater");
const { PLATFORMS, PLATFORM_IDS } = require("./lib/platforms");

const pkg = require("./package.json");

const PORT = Number(process.env.PORT || 3210);
const HOST = "127.0.0.1";
const app = express();

app.disable("x-powered-by");
app.use((req, res, next) => {
  const host = req.headers.host ?? "";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    return res.status(403).send("Доступ разрешён только с этого компьютера.");
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin) {
      try {
        const url = new URL(origin);
        if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
          return res.status(403).json({ error: "Запрос с чужого сайта отклонён." });
        }
      } catch {
        return res.status(403).json({ error: "Некорректный Origin." });
      }
    }
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});

app.use(express.json({ limit: "1mb" }));

const ALLOWED_IMAGES = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
]);

const ALLOWED_VIDEOS = new Map([
  ["video/mp4", ".mp4"],
  ["video/quicktime", ".mov"],
  ["video/webm", ".webm"],
  ["video/x-msvideo", ".avi"],
  ["video/x-matroska", ".mkv"],
  ["video/mpeg", ".mpeg"],
  ["video/3gpp", ".3gp"],
  ["video/x-ms-wmv", ".wmv"],
  ["video/x-flv", ".flv"],
]);

const ALLOWED_MEDIA = new Map([...ALLOWED_IMAGES, ...ALLOWED_VIDEOS]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".avi",
  ".mkv",
  ".mpeg",
  ".mpg",
  ".3gp",
  ".wmv",
  ".flv",
]);

const MAX_IMAGES = 10;
const MAX_VIDEOS = 3;
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_VIDEO_SIZE = 200 * 1024 * 1024;

function mediaKindOf(file) {
  const mime = String(file?.mimetype ?? "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  const ext = path.extname(String(file?.originalname ?? "")).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  return "";
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, paths.tmp),
    filename: (_req, file, cb) => {
      const ext =
        ALLOWED_MEDIA.get(file.mimetype) ??
        (path.extname(file.originalname).toLowerCase() || ".bin");
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
    },
  }),
  limits: {
    fileSize: MAX_VIDEO_SIZE,
    files: MAX_IMAGES + MAX_VIDEOS,
  },
  fileFilter: (_req, file, cb) => {
    const kind = mediaKindOf(file);
    if (!kind) {
      const error = new Error(
        "Можно прикреплять фотографии JPG, PNG, WebP, GIF и видео MP4, MOV, WebM, AVI, MKV.",
      );
      error.status = 400;
      cb(error);
      return;
    }
    file.kind = kind;
    cb(null, true);
  },
});

function decodeOriginalName(name, index, kind = "image") {
  let value = String(name || "").trim();
  const fallback = `${kind === "video" ? "Видео" : "Фото"} ${index + 1}`;
  if (!value) return fallback;
  if (/[ÐÑ][\x80-\xBF]/.test(value)) {
    try {
      const fixed = Buffer.from(value, "latin1").toString("utf8");
      if (!fixed.includes("\uFFFD")) value = fixed;
    } catch {
      // оставляем исходное имя
    }
  }
  value = value.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
  return value.slice(0, 100) || fallback;
}

function fileExtension(file) {
  return (
    ALLOWED_MEDIA.get(file.mimetype) ??
    (path.extname(file.originalname).toLowerCase() || ".bin")
  );
}

function moveUploads(files, postId) {
  const dir = path.join(paths.posts, postId);
  fs.mkdirSync(dir, { recursive: true });

  return files.map((file, index) => {
    const kind = file.kind === "video" ? "video" : "image";
    const fileName = `${String(index + 1).padStart(2, "0")}-${crypto
      .randomBytes(4)
      .toString("hex")}${fileExtension(file)}`;
    const destination = path.join(dir, fileName);
    try {
      fs.renameSync(file.path, destination);
    } catch {
      fs.copyFileSync(file.path, destination);
      fs.rmSync(file.path, { force: true });
    }
    return {
      name: decodeOriginalName(file.originalname, index, kind),
      file: fileName,
      path: destination,
      kind,
    };
  });
}

function validateMedia(files) {
  const images = files.filter((file) => file.kind !== "video");
  const videos = files.filter((file) => file.kind === "video");

  if (images.length > MAX_IMAGES) {
    return `Можно прикрепить не больше ${MAX_IMAGES} фотографий.`;
  }
  if (videos.length > MAX_VIDEOS) {
    return `Можно прикрепить не больше ${MAX_VIDEOS} видео.`;
  }
  const bigImage = images.find((file) => file.size > MAX_IMAGE_SIZE);
  if (bigImage) {
    return `Фотография «${decodeOriginalName(
      bigImage.originalname,
      0,
      "image",
    )}» больше 20 МБ.`;
  }
  const bigVideo = videos.find((file) => file.size > MAX_VIDEO_SIZE);
  if (bigVideo) {
    return `Видео «${decodeOriginalName(
      bigVideo.originalname,
      0,
      "video",
    )}» больше 200 МБ.`;
  }
  return "";
}

function cleanupTemp(files) {
  for (const file of files ?? []) {
    try {
      if (file.path && fs.existsSync(file.path)) fs.rmSync(file.path, { force: true });
    } catch {
      // временный файл удалится при следующей уборке
    }
  }
}

function parsePlatforms(value) {
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      list = value.split(",");
    }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((item) => String(item)).filter((id) => PLATFORM_IDS.includes(id)))];
}

function platformLabel(id) {
  return PLATFORMS[id]?.name ?? id;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, version: pkg.version, packaged: updater.isPackaged() });
});

app.get("/api/update", async (req, res) => {
  res.json(await updater.check({ force: req.query.force === "1" }));
});

app.get("/api/config", (_req, res) => {
  res.json({
    ...config.publicConfig(),
    statuses: status.getAll(),
    version: pkg.version,
    packaged: updater.isPackaged(),
    dataFolder: paths.data,
  });
});

app.put("/api/config", (req, res, next) => {
  try {
    const saved = config.save(req.body ?? {});
    res.json({
      ...config.publicConfig(),
      statuses: status.getAll(),
      version: pkg.version,
      packaged: updater.isPackaged(),
      dataFolder: paths.data,
      savedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(Object.assign(error, { status: 400 }));
  }
});

app.get("/api/status", (_req, res) => {
  res.json(status.getAll());
});

app.post("/api/status/:platform/check", async (req, res, next) => {
  const platform = req.params.platform;
  if (!PLATFORM_IDS.includes(platform)) {
    return res.status(404).json({ error: "Неизвестная площадка." });
  }
  try {
    const result = await login.check(platform);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/login/:platform", async (req, res, next) => {
  const platform = req.params.platform;
  if (!PLATFORM_IDS.includes(platform)) {
    return res.status(404).json({ error: "Неизвестная площадка." });
  }
  try {
    const options = req.body && typeof req.body === "object" ? req.body : {};
    const result = await login.start(platform, options);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/login/:platform/status", async (req, res, next) => {
  const platform = req.params.platform;
  if (!PLATFORM_IDS.includes(platform)) {
    return res.status(404).json({ error: "Неизвестная площадка." });
  }
  try {
    res.json(await login.poll(platform));
  } catch (error) {
    next(error);
  }
});

app.post("/api/login/:platform/close", async (req, res) => {
  await login.close(req.params.platform);
  res.json({ ok: true });
});

app.post("/api/publish", upload.array("media", MAX_IMAGES + MAX_VIDEOS), (req, res, next) => {
  const files = req.files ?? [];
  let postId = "";
  try {
    const text = String(req.body.text ?? "").trim();
    const platforms = parsePlatforms(req.body.platforms);

    if (!text && files.length === 0) {
      cleanupTemp(files);
      return res.status(400).json({ error: "Добавьте текст, фотографии или видео." });
    }
    if (text.length > 4000) {
      cleanupTemp(files);
      return res.status(400).json({
        error: "Текст длиннее 4000 символов. Столько принимают MAX и Дзен.",
      });
    }
    const mediaError = validateMedia(files);
    if (mediaError) {
      cleanupTemp(files);
      return res.status(400).json({ error: mediaError });
    }
    if (!platforms.length) {
      cleanupTemp(files);
      return res.status(400).json({ error: "Выберите хотя бы одну площадку." });
    }

    const cfg = config.load();
    const missing = platforms.filter((platform) => !cfg.platforms[platform].url);
    if (!cfg.demoMode && missing.length) {
      cleanupTemp(files);
      return res.status(400).json({
        error: `Укажите ссылки на сообщества: ${missing.map(platformLabel).join(", ")}.`,
        missing,
      });
    }

    postId = jobs.makeId();
    const media = moveUploads(files, postId);
    const job = jobs.createJob({
      id: postId,
      text,
      media,
      platforms,
      demo: cfg.demoMode,
    });
    jobs.start(job);

    return res.status(202).json({
      jobId: job.id,
      demo: job.demo,
      status: job.status,
    });
  } catch (error) {
    cleanupTemp(files);
    if (postId) {
      fs.rmSync(path.join(paths.posts, postId), { recursive: true, force: true });
    }
    next(error);
  } finally {
    cleanupTemp(files);
  }
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    return res.status(404).json({ error: "Публикация не найдена. Возможно, программа перезапускалась." });
  }
  res.json(jobs.publicJob(job));
});

app.post("/api/jobs/:id/retry", (req, res, next) => {
  try {
    const requested = parsePlatforms(req.body?.platforms);
    const existing = jobs.get(req.params.id);

    if (existing) {
      const platforms = requested.filter((platform) => existing.platforms.includes(platform));
      if (!platforms.length) {
        return res.status(400).json({ error: "Не выбрано ни одной площадки для повтора." });
      }
      const job = jobs.createJob({
        text: existing.text,
        media: jobs.normalizeMedia(existing.media, existing.images),
        platforms,
        demo: config.load().demoMode,
      });
      jobs.start(job);
      return res.status(202).json({ jobId: job.id, demo: job.demo });
    }

    const item = history.get(req.params.id);
    if (!item) return res.status(404).json({ error: "Публикация не найдена в истории." });
    const platforms = requested.filter((platform) => (item.platforms ?? []).includes(platform));
    if (!platforms.length) {
      return res.status(400).json({ error: "Не выбрано ни одной площадки для повтора." });
    }
    const job = jobs.retryFromHistory(item.id, platforms);
    return res.status(202).json({ jobId: job.id, demo: job.demo });
  } catch (error) {
    next(error);
  }
});

app.get("/api/history", (req, res) => {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 40));
  res.json({ items: history.list(limit) });
});

app.get("/api/history/:id", (req, res) => {
  const item = history.get(req.params.id);
  if (!item) return res.status(404).json({ error: "Публикация не найдена." });
  res.json(history.toPublic(item));
});

async function clearPublishingProfile() {
  const profile = paths.profile;
  let lastError = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      if (fs.existsSync(profile)) {
        fs.rmSync(profile, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 250,
        });
      }
      fs.mkdirSync(profile, { recursive: true });
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  throw new Error(
    `Не удалось очистить профиль браузера: ${lastError?.message ?? "файлы заняты"}`,
  );
}

app.post("/api/sessions/clear", async (_req, res, next) => {
  try {
    if (jobs.hasRunning()) {
      return res.status(409).json({
        error: "Дождитесь окончания публикации, затем попробуйте снова.",
      });
    }
    await login.clearAll();
    // Даём браузеру освободить файлы профиля после закрытия.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await clearPublishingProfile();

    const cfg = config.load();
    for (const id of PLATFORM_IDS) {
      const configured = Boolean(cfg.platforms?.[id]?.url);
      status.set(
        id,
        configured ? "needs_login" : "unknown",
        configured ? "Сессии очищены. Войдите заново." : "",
      );
    }
    res.json({ ok: true, statuses: status.getAll() });
  } catch (error) {
    next(error);
  }
});

app.post("/api/open-data-folder", (_req, res) => {
  try {
    if (process.platform === "win32") {
      spawn("explorer.exe", [paths.data], { detached: true, stdio: "ignore" }).unref();
    } else {
      const command = process.platform === "darwin" ? "open" : "xdg-open";
      spawn(command, [paths.data], { detached: true, stdio: "ignore" }).unref();
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.use("/media", express.static(paths.posts, { fallthrough: false }));
app.use("/diagnostics", express.static(paths.diagnostics, { fallthrough: false }));
app.use(express.static(paths.public, { extensions: ["html"] }));

app.use((req, res) => {
  res.status(404).json({ error: "Страница не найдена." });
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    cleanupTemp(req.files ?? []);
    const messages = {
      LIMIT_FILE_SIZE: "Файл больше 200 МБ. Видео — до 200 МБ, фото — до 20 МБ.",
      LIMIT_FILE_COUNT: `Можно прикрепить не больше ${MAX_IMAGES} фото и ${MAX_VIDEOS} видео.`,
      LIMIT_UNEXPECTED_FILE: "Слишком много файлов.",
    };
    return res.status(400).json({
      error: messages[error.code] ?? `Ошибка загрузки файла: ${error.message}`,
    });
  }
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Некорректный JSON в запросе." });
  }
  const statusCode = Number(error.status || error.statusCode || 500);
  if (statusCode >= 500) console.error(error);
  res.status(statusCode).json({
    error: statusCode >= 500 ? "Внутренняя ошибка программы. Подробности в окне консоли." : error.message,
  });
});

let uiWindow = null;

function findUiBrowser() {
  try {
    const executable = require("playwright").chromium.executablePath();
    if (executable && fs.existsSync(executable)) return executable;
  } catch {
    // ниже попробуем браузер по умолчанию
  }
  return "";
}

function startUiWatchdog(targetPid) {
  if (!targetPid) return;
  try {
    const watchdog = spawn(
      process.execPath,
      [path.join(__dirname, "lib", "ui-watchdog.js"), String(process.pid), String(targetPid)],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    watchdog.unref();
  } catch {
    // сторож не критичен для работы программы
  }
}

function openDefaultBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    } else {
      const command = process.platform === "darwin" ? "open" : "xdg-open";
      spawn(command, [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // пользователь откроет ссылку сам
  }
}

// Открываем интерфейс в отдельном окне Chromium (режим приложения), чтобы
// окно программы и окно консоли были связаны: закрыли окно — завершилась
// программа и консоль; закрыли консоль — окно тоже закрывается.
function openAppWindow(url) {
  if (process.env.NO_OPEN === "1" || process.platform !== "win32") return false;
  const executable = findUiBrowser();
  if (!executable) return false;

  try {
    const profileDir = path.join(paths.data, "ui-window");
    fs.mkdirSync(profileDir, { recursive: true });
    const child = spawn(
      executable,
      [
        `--app=${url}`,
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate,OptimizationHints",
        "--window-size=1280,900",
        "--start-maximized",
      ],
      { stdio: "ignore", windowsHide: false },
    );
    const startedAt = Date.now();
    uiWindow = child;
    startUiWatchdog(child.pid);
    child.on("error", () => {
      if (uiWindow === child) uiWindow = null;
    });
    child.on("exit", () => {
      if (uiWindow !== child) return;
      uiWindow = null;
      if (shuttingDown) return;
      if (Date.now() - startedAt < 2500) {
        // Окно не успело открыться — открываем в браузере по умолчанию.
        openDefaultBrowser(url);
        return;
      }
      // Закрыли окно программы — завершаем сервер, а вместе с ним и консоль.
      shutdown();
    });
    return true;
  } catch {
    return false;
  }
}

function openApp(url) {
  if (process.env.NO_OPEN === "1") return;
  if (openAppWindow(url)) return;
  openDefaultBrowser(url);
}

function stopUiWindow() {
  const child = uiWindow;
  if (!child) return;
  uiWindow = null;
  try {
    if (child.pid) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
  } catch {
    // окно уже закрыто
  }
  try {
    child.kill();
  } catch {
    // окно уже закрыто
  }
}

const server = app.listen(PORT, HOST, () => {
  jobs.recoverInterrupted();
  const url = `http://${HOST}:${PORT}`;
  console.log("");
  console.log(`  Публикатор ${pkg.version}`);
  console.log("  Разработчик: Артур Рашитов, 2026");
  console.log(`  Открывайте: ${url}`);
  console.log("  Окно программы связано с этой консолью: закроете окно — закроется консоль,");
  console.log("  закроете консоль — закроется окно программы.");
  console.log("");
  setTimeout(() => openApp(url), 350);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error("");
    console.error(`  Порт ${PORT} уже занят.`);
    console.error("  Возможно, публикатор уже запущен в другом окне.");
    console.error("  Закройте старое окно и запустите программу снова.");
    console.error("");
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopUiWindow();
  console.log("\n  Закрываем браузер и сохраняем данные…");
  await browser.closeBrowser();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("exit", stopUiWindow);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// На Windows закрытие окна консоли приходит как SIGHUP: успеваем сохранить куки.
process.on("SIGHUP", shutdown);
process.on("uncaughtException", (error) => {
  console.error("Непойманная ошибка:", error);
});
