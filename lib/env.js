// Совместимость с переменными окружения прошлых версий лаунчера:
// если новая переменная PUBLISHER_* не задана, ищем переменную с тем же
// суффиксом (например, *_DATA_DIR, *_APP_VERSION, *_LAUNCHER).
function envValue(name) {
  const direct = process.env[name];
  if (direct) return direct;
  const suffix = String(name).replace(/^PUBLISHER_/, "");
  const pattern = new RegExp(`^(?!PUBLISHER_)[A-Z][A-Z0-9]*_${suffix}$`);
  for (const [key, value] of Object.entries(process.env)) {
    if (value && pattern.test(key)) return value;
  }
  return "";
}

module.exports = { envValue };
