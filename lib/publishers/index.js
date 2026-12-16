const vk = require("./vk");
const ok = require("./ok");
const max = require("./max");
const dzen = require("./dzen");

const adapters = { vk, ok, max, dzen };

async function publish(platform, options) {
  const adapter = adapters[platform];
  if (!adapter) throw new Error(`Неизвестная площадка: ${platform}`);
  return adapter.publish(options);
}

async function checkLogin(platform, context) {
  if (platform === "vk") return vk.checkLogin(context);
  if (platform === "dzen") return dzen.checkLogin(context);

  try {
    if (platform === "ok") {
      const cookies = await context.cookies("https://ok.ru");
      const connected = cookies.some((cookie) =>
        ["AUTHCODE", "VINF", "VID", "videochat"].includes(cookie.name),
      );
      return connected
        ? { state: "connected", message: "Вход в Одноклассники выполнен." }
        : { state: "unknown", message: "Вход в Одноклассники не проверен." };
    }
  } catch (error) {
    return { state: "unknown", message: error.message };
  }

  return { state: "unknown", message: "Статус проверяется при входе." };
}

module.exports = { publish, checkLogin };
