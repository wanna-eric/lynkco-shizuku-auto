#!/data/data/com.termux/files/usr/bin/bash
# Pixel 本地 Termux 每日调度入口：
# - 自动加/释放 termux-wake-lock，避免锁屏定时执行中途 CPU 休眠；
# - 优先检查当日防重锁（已成功则零唤醒、零 ADB 探活直接退出）；
# - 自动检测并尝试重连本机回环 ADB（优先环境变量端口 -> 上次成功端口 -> adb mdns 自动发现）；
# - 若回环 ADB 断连不可用，主动通过 src.lynkco.notify 发送 Bark 告警，杜绝静默失效；
# - 默认带 `--skip-if-done` 执行 `python -m src.ui_auto.runner`（可传 `--force` 强制重跑）。
set -uo pipefail

export PATH="${PREFIX:-/data/data/com.termux/files/usr}/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
LOG_DIR="${PROJECT_DIR}/workspace/logs"
LOG_FILE="${LOG_DIR}/termux_daily.log"
LAST_PORT_FILE="${PROJECT_DIR}/workspace/last_adb_port.txt"

mkdir -p "${LOG_DIR}"

PYTHON_BIN="${PROJECT_DIR}/.venv/bin/python"
if [ ! -x "${PYTHON_BIN}" ]; then
  PYTHON_BIN="$(command -v python3 || command -v python || true)"
fi

log_msg() {
  local line
  line="$(date '+%Y-%m-%d %H:%M:%S') | TERMUX_RUN | $*"
  echo "${line}" | tee -a "${LOG_FILE}"
}

WAKE_LOCKED=0
cleanup() {
  if [ "${WAKE_LOCKED}" -eq 1 ] && command -v termux-wake-unlock >/dev/null 2>&1; then
    termux-wake-unlock >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if command -v termux-wake-lock >/dev/null 2>&1; then
  if termux-wake-lock >/dev/null 2>&1; then
    WAKE_LOCKED=1
  fi
fi

if [ -z "${PYTHON_BIN}" ]; then
  log_msg "[ERROR] 未找到 Python 可执行文件，请先运行 bash scripts/termux/bootstrap.sh"
  exit 1
fi

cd "${PROJECT_DIR}"

# 判断是否传入了 --force
IS_FORCE=0
for arg in "$@"; do
  if [ "${arg}" = "--force" ]; then
    IS_FORCE=1
    break
  fi
done

# 1. 非强制模式下先检查当日防重锁，若今日已完成则直接退出（不探测 ADB、不亮屏解锁；若开启 UI_NOTIFY_ON_SKIP=true 会发轻量跳过通知）
if [ "${IS_FORCE}" -eq 0 ]; then
  if "${PYTHON_BIN}" -m src.ui_auto.runner --check-done-only --notify-on-skip --no-file-log >>"${LOG_FILE}" 2>&1; then
    log_msg "今日领克签到与分享任务已完成，直接跳过（未触发 ADB 与亮屏解锁）。"
    exit 0
  fi
fi

# 2. 检查并尝试自动重连本机回环 ADB（127.0.0.1:*）
if ! command -v adb >/dev/null 2>&1; then
  log_msg "[ERROR] 未安装 adb（android-tools），触发 Bark 告警。"
  "${PYTHON_BIN}" -m src.ui_auto.runner --notify-adb-offline "Termux 未找到 adb 命令，请执行 pkg install android-tools。" >>"${LOG_FILE}" 2>&1 || true
  exit 2
fi

find_online_loopback() {
  adb devices 2>/dev/null | awk '$1 ~ /^127\.0\.0\.1:[0-9]+$/ && $2 == "device" { print $1; exit }'
}

try_connect_port() {
  local port="$1"
  if [ -z "${port}" ] || ! [[ "${port}" =~ ^[0-9]+$ ]]; then
    return 1
  fi
  log_msg "尝试重连本机回环 ADB: 127.0.0.1:${port}"
  adb connect "127.0.0.1:${port}" >>"${LOG_FILE}" 2>&1 || true
  sleep 1
  [ -n "$(find_online_loopback)" ]
}

read_env_port() {
  if [ -f "${PROJECT_DIR}/.env" ]; then
    awk -F= '/^[[:space:]]*TERMUX_ADB_LOOPBACK_PORT[[:space:]]*=/{gsub(/[[:space:]\r]/,"",$2); print $2; exit}' "${PROJECT_DIR}/.env"
  fi
}

adb start-server >>"${LOG_FILE}" 2>&1 || true
ONLINE_SERIAL="$(find_online_loopback)"

if [ -z "${ONLINE_SERIAL}" ]; then
  # 尝试 2a: .env 中显式配置的 TERMUX_ADB_LOOPBACK_PORT
  CFG_PORT="$(read_env_port)"
  if [ -n "${CFG_PORT}" ]; then
    try_connect_port "${CFG_PORT}" || true
  fi
fi

if [ -z "$(find_online_loopback)" ] && [ -f "${LAST_PORT_FILE}" ]; then
  # 尝试 2b: 上次成功记录的端口
  SAVED_PORT="$(tr -cd '0-9' < "${LAST_PORT_FILE}")"
  if [ -n "${SAVED_PORT}" ]; then
    try_connect_port "${SAVED_PORT}" || true
  fi
fi

if [ -z "$(find_online_loopback)" ]; then
  # 尝试 2c: 通过纯 Python mDNS 自动发现无线调试当前随机端口（解决 Termux adb 不支持 mdns 的限制）
  MDNS_PORTS="$("${PYTHON_BIN}" -m src.ui_auto.mdns_adb --timeout 2.5 2>/dev/null || true)"
  if [ -z "${MDNS_PORTS}" ]; then
    MDNS_PORTS="$(adb mdns services 2>/dev/null | awk '/_adb-tls-connect\._tcp/{for(i=1;i<=NF;i++) if($i ~ /:[0-9]+$/){sub(/^.*:/,"",$i); print $i}}' | sort -u)"
  fi
  for port in ${MDNS_PORTS}; do
    if try_connect_port "${port}"; then
      break
    fi
  done
fi

ONLINE_SERIAL="$(find_online_loopback)"
if [ -z "${ONLINE_SERIAL}" ]; then
  log_msg "[ERROR] 未检测到在线的本机回环 ADB 设备（127.0.0.1:*），发送 Bark 离线告警。"
  "${PYTHON_BIN}" -m src.ui_auto.runner --notify-adb-offline \
    "Termux 未检测到在线的本机回环 ADB 设备（127.0.0.1:*），自动重连失败。请检查手机无线调试开关与端口。" \
    >>"${LOG_FILE}" 2>&1 || true
  exit 2
fi

# 记录本次可用端口供下次断连快速重连
echo "${ONLINE_SERIAL##*:}" > "${LAST_PORT_FILE}"
log_msg "检测到在线回环设备: ${ONLINE_SERIAL}，开始执行每日任务..."

# 3. 执行自动化主流程（默认带 --skip-if-done；传入 --force 时 runner 自动覆盖跳过逻辑）
"${PYTHON_BIN}" -m src.ui_auto.runner --skip-if-done "$@" >>"${LOG_FILE}" 2>&1
RC=$?
log_msg "每日任务执行结束，exit_code=${RC}"
exit "${RC}"
