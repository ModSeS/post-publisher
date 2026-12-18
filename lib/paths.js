const fs = require("node:fs");
const path = require("node:path");
const { envValue } = require("./env");

const root = path.resolve(__dirname, "..");
// В установленной версии данные лежат отдельно от кода, чтобы обновления их не стирали.
const dataDir = envValue("PUBLISHER_DATA_DIR");
const data = dataDir ? path.resolve(dataDir) : path.join(root, "data");

const paths = {
  root,
  data,
  posts: path.join(data, "posts"),
  tmp: path.join(data, "tmp"),
  diagnostics: path.join(data, "diagnostics"),
  profile: path.join(data, "browser-profile"),
  config: path.join(data, "config.json"),
  status: path.join(data, "status.json"),
  history: path.join(data, "history.json"),
  public: path.join(root, "public"),
};

for (const dir of [paths.data, paths.posts, paths.tmp, paths.diagnostics, paths.profile]) {
  fs.mkdirSync(dir, { recursive: true });
}

module.exports = paths;
