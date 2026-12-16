/*
 * Проверка интерфейса в реальном браузере. Требует запущенный сервер:
 *   start.bat  (или node server.js)
 *   node test/ui-smoke.js
 *
 * Тест принудительно включает тестовый режим и возвращает настройки обратно,
 * поэтому реальные публикации не выполняются.
 */
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:3210";
const ARTIFACTS = path.join(__dirname, "artifacts");

// 1x1 PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==",
  "base64",
);

// Короткий валидный MP4 (1 секунда, синий экран), чтобы проверить превью видео.
const VIDEO = Buffer.from(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAQHbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAABG4AAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAzF0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAABG4AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAADwAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAARuAAAIAAABAAAAAAKpbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAA8AAAARABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACVG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAhRzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAA8ABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAM/+EAGWdkAAys2UFB+wEQAAADABAAAAMB4PFCmWABAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAHBgAAAAAAAAAGHN0dHMAAAAAAAAAAQAAABEAAAQAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAACYY3R0cwAAAAAAAAARAAAAAQAACAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAAQAAFAAAAAABAAAIAAAAAAEAAAAAAAAAAQAABAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAEQAAAAEAAABYc3RzegAAAAAAAAAAAAAAEQAAAvgAAAARAAAADgAAAA4AAAAOAAAAFwAAABAAAAAOAAAADgAAABcAAAAQAAAADgAAAA4AAAAWAAAAEAAAAA4AAAAOAAAAFHN0Y28AAAAAAAAAAQAABDcAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYzLjE2LjEwMAAAAAhmcmVlAAAEA21kYXQAAAKuBgX//6rcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIzIDA0ODBjYjAgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9NyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MTUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAABCZYiEABD//ubA+ZZaIeOAUIdrhk60i5SXikwyt4PpxAMuQ0PLnwACepTr3FxEIsVwtgIsAAAdENiArZTJZvFhJOZxAAAADUGaJGxD//6plgAAb8AAAAAKQZ5CeIb/AABQQQAAAAoBnmF0Qv8AAIOAAAAACgGeY2pC/wAAg4EAAAATQZpoSahBaJlMCH///qmWAABvwQAAAAxBnoZFESw3/wAAUEEAAAAKAZ6ldEL/AACDgQAAAAoBnqdqQv8AAIOAAAAAE0GarEmoQWyZTAh3//6plgAAb8AAAAAMQZ7KRRUsN/8AAFBBAAAACgGe6XRC/wAAg4AAAAAKAZ7rakL/AACDgAAAABJBmvBJqEFsmUwIX//+jLAAA2sAAAAMQZ8ORRUsN/8AAFBBAAAACgGfLXRC/wAAg4EAAAAKAZ8vakL/AACDgA==",
  "base64",
);

async function api(url, options = {}) {
  const response = await fetch(`${BASE}${url}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
  return response.json();
}

(async () => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });

  const original = await api("/api/config");
  await api("/api/config", {
    method: "PUT",
    body: JSON.stringify({ demoMode: true }),
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
    });

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.fill("#postText", "Проверка интерфейса публикатора РКЦЗ РБ");
    await page.setInputFiles("#fileInput", [
      { name: "test.png", mimeType: "image/png", buffer: PNG },
      { name: "clip.mp4", mimeType: "video/mp4", buffer: VIDEO },
    ]);

    const rows = await page.locator(".platform-row").count();
    if (rows !== 4) throw new Error(`Ожидалось 4 площадки, найдено ${rows}`);
    const videos = await page.locator(".preview.video").count();
    if (videos !== 1) throw new Error(`Ожидалось превью видео, найдено ${videos}`);
    if (!(await page.locator("#mediaHint").isVisible())) {
      throw new Error("Не показана подсказка о публикации видео");
    }

    await page.screenshot({ path: path.join(ARTIFACTS, "ui-before.png"), fullPage: true });
    await page.click("#publishBtn");
    await page.waitForSelector("#progressCard:not(.hidden)", { timeout: 15000 });
    await page.waitForFunction(
      () => !document.querySelector("#progressTitle")?.textContent?.includes("Тестовая публикация"),
      { timeout: 30000 },
    );
    await page.screenshot({ path: path.join(ARTIFACTS, "ui-after.png"), fullPage: true });

    const title = await page.textContent("#progressTitle");
    const sub = await page.textContent("#progressSub");
    const failed = await page.locator(".progress-state.error").count();
    console.log(JSON.stringify({ title, sub, failed, errors }, null, 2));

    await page.click("#historyBtn");
    await page.waitForSelector("#historyList .history-item", { timeout: 10000 });
    await page.locator("#historyList .history-details summary").first().click();
    await page.waitForSelector("#historyList .history-video", { timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACTS, "ui-history.png"), fullPage: true });

    if (failed > 0) throw new Error("В тестовом режиме есть ошибки публикации");
    if (errors.length) throw new Error(errors.join("\n"));
  } finally {
    await browser.close();
    await api("/api/config", {
      method: "PUT",
      body: JSON.stringify({ demoMode: Boolean(original.demoMode) }),
    });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
