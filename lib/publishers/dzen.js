const fs = require("node:fs");
const path = require("node:path");
const { imageSize } = require("image-size");
const { USER_AGENT } = require("../browser");
const {
  LoginRequiredError,
  PublishError,
  normalize,
} = require("./base");

const DZEN = "https://dzen.ru";
const LINK_RE = /https?:\/\/[^\s<>"'«»]+/g;

function cleanUrl(rawUrl) {
  let url = rawUrl;
  for (;;) {
    if (/[.,;:!?]$/.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    const last = url.at(-1);
    if (last && ")]}".includes(last)) {
      const open = { ")": "(", "]": "[", "}": "{" }[last];
      const opens = url.split(open).length - 1;
      const closes = url.split(last).length - 1;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

function codePointLength(value) {
  return [...value].length;
}

function parseBlocks(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const prefixes = [
        [/^###\s+/, "header-three"],
        [/^##\s+/, "header-two"],
        [/^[-*]\s+/, "unordered-list-item"],
        [/^\d+[.)]\s+/, "ordered-list-item"],
        [/^>\s+/, "blockquote"],
      ];
      const prefix = prefixes.find(([regex]) => regex.test(line));
      if (prefix) {
        return { type: prefix[1], text: line.replace(prefix[0], "") };
      }
      return { type: "unstyled", text: line };
    });
}

function buildDraft(text) {
  const items = parseBlocks(text);
  const entityMap = {};
  let entityIndex = 0;

  const blocks = items.map((item, index) => {
    const entityRanges = [];
    for (const match of item.text.matchAll(LINK_RE)) {
      const url = cleanUrl(match[0]);
      entityMap[entityIndex] = {
        type: "LINK",
        mutability: "MUTABLE",
        data: { url },
      };
      entityRanges.push({
        offset: codePointLength(item.text.slice(0, match.index)),
        length: codePointLength(url),
        key: entityIndex,
      });
      entityIndex += 1;
    }
    return {
      key: `k${index}`,
      text: item.text,
      type: item.type,
      depth: 0,
      inlineStyleRanges: [],
      entityRanges,
      data: {},
    };
  });

  return {
    raw: { blocks, entityMap },
    snippet: items
      .filter((item) => item.type === "unstyled")
      .map((item) => item.text)
      .slice(0, 3)
      .join("\n")
      .slice(0, 300),
  };
}

function channelSlug(targetUrl) {
  const raw = String(targetUrl ?? "").trim();
  if (!raw) {
    throw new PublishError(
      "Укажите ссылку на канал Дзена в настройках, например https://dzen.ru/rkczrb",
    );
  }

  let value = raw;
  if (!/^https?:\/\//i.test(value) && /^(www\.)?dzen\.ru(\/|$)/i.test(value)) {
    value = `https://${value}`;
  }

  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new PublishError(
        "Не удалось разобрать ссылку на Дзен. Нужен адрес вида https://dzen.ru/название.",
      );
    }
    if (!/(^|\.)dzen\.ru$/i.test(url.hostname)) {
      throw new PublishError(
        "Ссылка должна вести на dzen.ru, например https://dzen.ru/название.",
      );
    }
    value = url.pathname;
  }

  const parts = value.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "profile" && parts[1] === "editor") {
    return parts.slice(2).join("/");
  }
  if (parts[0] === "id" && parts[1]) return `id/${parts[1]}`;
  if (parts.length === 1) return parts[0];
  return parts[0] ?? "";
}

function studioUrl(slug) {
  const encoded = String(slug)
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `${DZEN}/profile/editor/${encoded}`;
}

function headers(extra = {}) {
  return {
    "User-Agent": USER_AGENT,
    "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
    Accept: "application/json, text/plain, */*",
    ...extra,
  };
}

async function readJson(response, context = "") {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    if (/passport\.yandex|sso\.passport|Яндекс ID|войти/i.test(text)) {
      throw new LoginRequiredError(
        "Дзен просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }
    throw new PublishError(
      `Дзен вернул неожиданный ответ${context ? ` (${context})` : ""}.`,
      { status: response.status(), body: text.slice(0, 500) },
    );
  }
}

async function getStudio(context, slug) {
  const response = await context.request.get(studioUrl(slug), {
    headers: headers({ Accept: "text/html,application/xhtml+xml" }),
    maxRedirects: 0,
    timeout: 60000,
  });
  const status = response.status();
  const location = response.headers().location ?? "";

  if (status >= 300 && status < 400) {
    if (/passport|sso/i.test(location)) {
      throw new LoginRequiredError(
        "Дзен просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }
    throw new PublishError(
      `Студия Дзена перенаправила на ${location || "другую страницу"}. Проверьте ссылку на канал.`,
    );
  }

  const html = await response.text();
  const publisherId = html.match(/"publisherId"\s*:\s*"?(\d+)"?/)?.[1];
  if (publisherId) return { publisherId, html };

  if (/passport\.yandex|sso\.passport/i.test(response.url()) || /Яндекс ID|Войти в Дзен/i.test(html)) {
    throw new LoginRequiredError(
      "Дзен просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
    );
  }

  throw new PublishError(
    `Не удалось открыть студию канала «${slug}». Проверьте ссылку на канал и права доступа.`,
    { status, html: html.slice(0, 500) },
  );
}

async function getCsrf(context) {
  const response = await context.request.get(`${DZEN}/media-api/csrf-token`, {
    headers: headers(),
    timeout: 30000,
  });
  const data = await readJson(response, "csrf-token");
  const token = data?.result ?? data?.token ?? data?.csrfToken;
  if (typeof token !== "string" || !token) {
    throw new PublishError("Дзен не выдал CSRF-токен для публикации.");
  }
  return token;
}

async function apiRequest(context, path, { csrf = "", json, multipart } = {}) {
  const response = await context.request.fetch(`${DZEN}${path}`, {
    method: json || multipart ? "POST" : "GET",
    headers: headers({
      ...(csrf ? { "X-Csrf-Token": csrf } : {}),
      ...(json ? { "Content-Type": "application/json" } : {}),
    }),
    data: json ? JSON.stringify({ ...json, fp: "" }) : undefined,
    multipart,
    maxRedirects: 0,
    timeout: 90000,
  });

  if ([401, 403].includes(response.status()) && /passport|login|auth/i.test(response.url())) {
    throw new LoginRequiredError(
      "Сессия Дзена истекла. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
    );
  }

  const data = await readJson(response, path.split("?")[0]);
  if (!response.ok() || data?.errors?.length) {
    const message =
      data?.errors?.[0]?.message ??
      data?.message ??
      `Дзен отклонил запрос (${response.status()}).`;
    const error = new PublishError(`Дзен: ${String(message).slice(0, 300)}`, {
      status: response.status(),
      path,
      body: JSON.stringify(data).slice(0, 800),
    });
    if (/captcha|капч/i.test(String(message))) error.code = "CAPTCHA";
    throw error;
  }
  return data;
}

async function deleteDraft(context, publisherId, publicationId, csrf) {
  await context.request
    .fetch(`${DZEN}/editor-api/v2/publisher/${publisherId}/publications/${publicationId}`, {
      method: "DELETE",
      headers: headers({ "X-Csrf-Token": csrf }),
      maxRedirects: 0,
      timeout: 30000,
    })
    .catch(() => {});
}

function uploadMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
    }[ext] ?? "application/octet-stream"
  );
}

function ratioFrom(uploaded, filePath) {
  const sizes = uploaded?.sizes ?? {};
  const size = sizes.orig ?? sizes.scale_1200 ?? sizes.scale_960 ?? sizes.scale_600;
  let width = Number(size?.width ?? 0);
  let height = Number(size?.height ?? 0);

  if ((!width || !height) && filePath) {
    try {
      const local = imageSize(fs.readFileSync(filePath));
      width = local.width;
      height = local.height;
    } catch {
      // если не удалось прочитать размеры, возьмём 16:9
    }
  }

  const k = width && height ? width / height : 16 / 9;
  if (k > 1.5) return "ratio-16x9";
  if (k > 1.15) return "ratio-4x3";
  if (k > 0.9) return "ratio-1x1";
  return "ratio-4x5";
}

async function publish({ context, text, media = [], targetUrl, jobId }) {
  const images = media.filter((item) => item.kind !== "video").map((item) => item.path);
  const videos = media.filter((item) => item.kind === "video").map((item) => item.path);
  const cleanText = String(text ?? "").trim();

  if (videos.length && !images.length && !cleanText) {
    throw new PublishError(
      "Дзен не принимает видео в коротких постах. Добавьте текст или фото для Дзена либо снимите эту площадку.",
    );
  }

  const warnings = videos.length
    ? ["Видео не отправлено в Дзен: короткие посты поддерживают только фото и текст."]
    : [];

  const slug = channelSlug(targetUrl);
  if (!slug) {
    throw new PublishError(
      "В ссылке на Дзен не найден канал. Укажите адрес вида https://dzen.ru/название.",
    );
  }

  let publisherId = "";
  let publicationId = "";
  let csrf = "";
  const editUrl = () => `https://dzen.ru/profile/editor/id/${publisherId}?briefEditorPublicationId=${publicationId}`;

  try {
    const cookies = await context.cookies("https://dzen.ru");
    const session = cookies.find((cookie) =>
      ["Session_id", "dzen_sess_id"].includes(cookie.name),
    )?.value;
    if (session && /^noauth:/i.test(session)) {
      throw new LoginRequiredError(
        "Дзен просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.",
      );
    }

    const studio = await getStudio(context, slug);
    publisherId = studio.publisherId;
    csrf = await getCsrf(context);

    const created = await apiRequest(
      context,
      `/editor-api/v2/add-publication?publisherId=${encodeURIComponent(publisherId)}`,
      {
        csrf,
        json: { title: "", publisherId, publicationType: "brief" },
      },
    );
    publicationId = created?.id ?? created?.result?.id;
    if (!publicationId) {
      throw new PublishError("Дзен не вернул идентификатор черновика.");
    }

    const uploaded = [];
    for (const imagePath of images) {
      const buffer = fs.readFileSync(imagePath);
      const result = await apiRequest(
        context,
        `/editor-api/v2/add-image?publicationId=${encodeURIComponent(
          publicationId,
        )}&publisherId=${encodeURIComponent(publisherId)}`,
        {
          csrf,
          multipart: {
            image: {
              name: path.basename(imagePath),
              mimeType: uploadMime(imagePath),
              buffer,
            },
          },
        },
      );
      uploaded.push({ ...result, localPath: imagePath });
    }

    const draft = buildDraft(text);
    const ratio = uploaded[0] ? ratioFrom(uploaded[0], uploaded[0].localPath) : "ratio-16x9";
    const contentState = JSON.stringify({
      gallery: {
        ratio,
        baseRatio: ratio,
        items: uploaded.map((item) => ({ imageId: { id: item.id } })),
      },
      content: JSON.stringify(draft.raw),
    });

    const common = {
      id: publicationId,
      preview: {
        title: "",
        snippet: draft.snippet,
        galleryPreviewImages: [],
      },
      snippetFrozen: false,
      hasNativeAds: false,
      commentsFlagState: "on",
      delayedPublicationFlagState: "off",
      visibleComments: "subscribe-visible",
      visibilityType: "all",
      premiumTariffs: [],
      tagsInput: { tags: [], detectedTagsShown: false },
      articleContent: { contentState },
      darkPost: false,
    };

    await apiRequest(
      context,
      `/editor-api/v2/update-publication-content?publisherId=${encodeURIComponent(publisherId)}`,
      { csrf, json: common },
    );

    try {
      await apiRequest(
        context,
        `/editor-api/v2/update-publication-content-and-publish?publisherId=${encodeURIComponent(
          publisherId,
        )}`,
        { csrf, json: common },
      );
    } catch (error) {
      if (error.code === "CAPTCHA") {
        throw new PublishError(
          `Дзен просит капчу. Черновик сохранён — откройте студию и опубликуйте вручную: ${editUrl()}`,
          { needsManual: true, editUrl: editUrl() },
        );
      }
      throw new PublishError(
        `Дзен не опубликовал пост: ${error.message}. Черновик сохранён: ${editUrl()}`,
        { needsManual: true, editUrl: editUrl(), ...(error.details ?? {}) },
      );
    }

    return {
      url: `https://dzen.ru/media/id/${publisherId}/${publicationId}`,
      message: videos.length
        ? "Текст и фото опубликованы в Дзене без видео."
        : "Пост опубликован в Дзене.",
      warnings,
    };
  } catch (error) {
    if (error.code === "LOGIN_REQUIRED") throw error;
    if (publicationId && publisherId && csrf && !error.details?.needsManual) {
      await deleteDraft(context, publisherId, publicationId, csrf);
    }
    if (error instanceof PublishError) throw error;
    throw new PublishError(
      `Ошибка публикации в Дзене: ${error.message}`,
      { publicationId, publisherId },
    );
  }
}

async function checkLogin(context) {
  try {
    const cookies = await context.cookies("https://dzen.ru");
    const session = cookies.find((cookie) =>
      ["Session_id", "dzen_sess_id"].includes(cookie.name),
    )?.value?.trim();
    const zenSession = cookies.find((cookie) => cookie.name === "zen_session_id")?.value?.trim();
    const login = cookies.find((cookie) => cookie.name === "yandex_login")?.value?.trim();

    if (login || zenSession || (session && !/^noauth:/i.test(session))) {
      return { state: "connected", message: "Вход в Дзен выполнен." };
    }
    if (session && /^noauth:/i.test(session)) {
      return { state: "needs_login", message: "Нужно войти в Дзен." };
    }

    const response = await context.request.get(`${DZEN}/`, {
      headers: headers({ Accept: "text/html,application/xhtml+xml" }),
      maxRedirects: 10,
      timeout: 30000,
    });
    const html = await response.text();
    if (response.status() === 200 && !/data-testid=["']login-button["']/i.test(html)) {
      return { state: "connected", message: "Вход в Дзен выполнен." };
    }
    if (
      /data-testid=["']login-button["']/i.test(html) ||
      /passport\.yandex|sso\.passport/i.test(response.url())
    ) {
      return { state: "needs_login", message: "Нужно войти в Дзен." };
    }
    return { state: "unknown", message: "Не удалось определить вход в Дзен." };
  } catch (error) {
    return { state: "unknown", message: normalize(error.message).slice(0, 200) };
  }
}

module.exports = {
  publish,
  checkLogin,
  buildDraft,
  channelSlug,
  parseBlocks,
};
