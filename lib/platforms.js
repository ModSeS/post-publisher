const PLATFORMS = {
  vk: {
    id: "vk",
    name: "ВКонтакте",
    short: "VK",
    badgeClass: "badge-vk",
    color: "#0077ff",
    description: "Сообщество",
    loginUrl: "https://vk.com/login",
    placeholder: "https://vk.com/community",
    hint: "Откройте сообщество и скопируйте адрес из строки браузера.",
  },
  ok: {
    id: "ok",
    name: "Одноклассники",
    short: "OK",
    badgeClass: "badge-ok",
    color: "#ee8208",
    description: "Группа",
    loginUrl: "https://ok.ru/",
    placeholder: "https://ok.ru/group/12345678901234",
    hint: "Ссылка на группу вида https://ok.ru/group/…",
  },
  max: {
    id: "max",
    name: "MAX",
    short: "MAX",
    badgeClass: "badge-max",
    color: "#4b6eff",
    description: "Канал или чат",
    loginUrl: "https://web.max.ru/",
    placeholder: "https://web.max.ru/…",
    hint: "Откройте канал на web.max.ru и скопируйте адрес из строки браузера.",
  },
  dzen: {
    id: "dzen",
    name: "Дзен",
    short: "Дзен",
    badgeClass: "badge-dzen",
    color: "#111111",
    description: "Канал",
    loginUrl: "https://dzen.ru/",
    placeholder: "https://dzen.ru/channel",
    hint: "Подойдёт ссылка на канал вида https://dzen.ru/название или https://dzen.ru/id/…",
  },
};

const PLATFORM_IDS = Object.keys(PLATFORMS);

module.exports = { PLATFORMS, PLATFORM_IDS };
