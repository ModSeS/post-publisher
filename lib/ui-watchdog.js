// Сторож окна программы: если процесс публикатора закрыли вместе с консолью
// (например, нажали крестик в окне консоли), завершаем и окно сайта.
const { spawnSync } = require("node:child_process");

const parentPid = Number(process.argv[2]);
const targetPid = Number(process.argv[3]);

if (!parentPid || !targetPid) {
  process.exit(0);
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function killTarget() {
  try {
    spawnSync("taskkill", ["/PID", String(targetPid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // процесс уже завершился
  }
}

const timer = setInterval(() => {
  const targetAlive = alive(targetPid);
  if (!targetAlive) {
    clearInterval(timer);
    process.exit(0);
  }
  if (!alive(parentPid)) {
    killTarget();
    clearInterval(timer);
    process.exit(0);
  }
}, 500);
