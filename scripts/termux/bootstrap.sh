#!/data/data/com.termux/files/usr/bin/bash
# Pixel 本地 Termux 一键初始化脚本：
# - 安装 Termux 官方预编译依赖（python / android-tools / cronie / termux-api / python-lxml / python-pillow）
# - 创建继承系统预编译包的 `.venv`（避免手机端编译 lxml / Pillow 卡壳）
# - 初始化适配 Termux 回环 ADB 的 `.env`（若 PC 端已推送 .env 则无损保留）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

echo "=== [1/6] 检测 Termux 运行环境 ==="
if ! command -v pkg >/dev/null 2>&1 || [ -z "${PREFIX:-}" ]; then
  echo "[ERROR] 当前不在 Termux 环境中，请在手机 Termux App 内执行本脚本。" >&2
  exit 1
fi

case "${PROJECT_DIR}" in
  /sdcard/*|/storage/emulated/*)
    echo "[ERROR] 当前项目位于共享存储 (${PROJECT_DIR})，Android 禁止在该目录执行脚本或创建 venv 软链。" >&2
    echo "请先复制到 Termux 私有目录后再运行：" >&2
    echo "  cp -r /sdcard/Download/lky_termux ~/lky && cd ~/lky && bash scripts/termux/bootstrap.sh" >&2
    exit 1
    ;;
esac

echo "项目目录: ${PROJECT_DIR}"
echo "Termux PREFIX: ${PREFIX}"

echo "=== [2/6] 安装 Termux 基础包与预编译原生 Python 扩展 ==="
pkg update -y
pkg install -y python android-tools cronie python-lxml

# 预编译 python-pillow 与 termux-api 按需安装（失败不阻断，后续自动降级）
if ! pkg install -y python-pillow; then
  echo "[WARN] 预编译包 python-pillow 安装失败，将尝试无 Pillow 降级安装纯 Python 依赖。"
fi
if ! pkg install -y termux-api; then
  echo "[WARN] 可选包 termux-api 安装失败（不影响 core termux-wake-lock 与主流程）。"
fi

echo "=== [3/6] 创建虚拟环境（复用 Termux 预编译系统包） ==="
VENV_DIR="${PROJECT_DIR}/.venv"
if [ ! -d "${VENV_DIR}" ]; then
  python -m venv --system-site-packages "${VENV_DIR}"
fi
PYTHON_BIN="${VENV_DIR}/bin/python"
PIP_BIN="${VENV_DIR}/bin/pip"

echo "=== [4/6] 安装精简 Python 依赖 (requirements-termux.txt) ==="
if "${PYTHON_BIN}" -c "import PIL" >/dev/null 2>&1; then
  "${PIP_BIN}" install --prefer-binary -r "${PROJECT_DIR}/requirements-termux.txt"
else
  echo "[WARN] 当前环境未检测到系统 Pillow，改用防编译降级策略安装纯 Python 依赖..."
  "${PIP_BIN}" install --prefer-binary \
    "requests>=2.31.0,<3.0.0" \
    "python-dotenv>=1.0.0,<2.0.0" \
    "loguru>=0.7.0,<1.0.0" \
    "retry2>=0.9.5,<0.10.0" \
    "packaging>=24.0" \
    "deprecation>=2.1.0,<3.0.0" \
    "click>=8.1.0"
  "${PIP_BIN}" install --no-deps "adbutils>=2.11.0,<3.0.0" "uiautomator2>=3.5.0,<4.0.0"
  echo "[WARN] 注意：uiautomator2 底层导入依赖 PIL，若实跑提示缺少 PIL，请切源后执行 pkg install python-pillow。"
fi

echo "=== [5/6] 初始化目录、权限、自启钩子与 .env ==="
mkdir -p "${PROJECT_DIR}/workspace/logs" "${PROJECT_DIR}/workspace/ui_runs" "${PROJECT_DIR}/workspace/ui_dumps"
chmod +x "${PROJECT_DIR}/scripts/termux/bootstrap.sh" "${PROJECT_DIR}/scripts/termux/run_daily.sh"

# 幂等写入 ~/.bashrc：每次打开 Termux 自动确保 crond 存活
BASHRC_FILE="${HOME}/.bashrc"
touch "${BASHRC_FILE}"
if ! grep -q '# lky-auto-crond' "${BASHRC_FILE}" 2>/dev/null; then
  printf '\n# lky-auto-crond\npgrep -x crond >/dev/null 2>&1 || crond >/dev/null 2>&1\n' >> "${BASHRC_FILE}"
  echo "[INFO] 已向 ~/.bashrc 添加 crond 自动拉起钩子。"
fi

# 预置 ~/.termux/boot/start-lky.sh（若后续安装 Termux:Boot 插件，开机解锁后即自动拉起 crond）
BOOT_DIR="${HOME}/.termux/boot"
mkdir -p "${BOOT_DIR}"
cat > "${BOOT_DIR}/start-lky.sh" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
export PATH="${PREFIX:-/data/data/com.termux/files/usr}/bin:${PATH}"
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock >/dev/null 2>&1 || true
pgrep -x crond >/dev/null 2>&1 || crond >/dev/null 2>&1
EOF
chmod +x "${BOOT_DIR}/start-lky.sh"

ENV_FILE="${PROJECT_DIR}/.env"
if [ ! -f "${ENV_FILE}" ]; then
  if [ -f "${PROJECT_DIR}/.env.example" ]; then
    cp "${PROJECT_DIR}/.env.example" "${ENV_FILE}"
    sed -i 's|^ANDROID_SERIAL=.*|ANDROID_SERIAL=auto-loopback|' "${ENV_FILE}"
    echo "[INFO] 已基于 .env.example 生成初始 .env（ANDROID_SERIAL=auto-loopback），请补填 LYNKCO_BARK_KEY 与 ANDROID_UNLOCK_PIN。"
  else
    cat > "${ENV_FILE}" <<'EOF'
ANDROID_SERIAL=auto-loopback
ANDROID_UNLOCK_MODE=pin
ANDROID_UNLOCK_PIN=
ANDROID_LOCK_AFTER_RUN=true
LYNKCO_BARK_KEY=
LYNKCO_BARK_GROUP=example
LYNKCO_BARK_TTL=600
LYNKCO_BARK_METHOD=get
EOF
    echo "[INFO] 已生成精简 .env 模板，请补填 LYNKCO_BARK_KEY 与 ANDROID_UNLOCK_PIN。"
  fi
else
  echo "[INFO] 检测到已有 .env（已完整保留，未覆盖）。"
fi

echo "=== [6/6] 校验源码语法 ==="
"${PYTHON_BIN}" -m compileall -q "${PROJECT_DIR}/src"

echo ""
echo "[OK] Termux 环境初始化完成！"
echo "后续步骤："
echo "  1) 开启「设置 -> 开发者选项 -> 无线调试」，分屏执行配对与连接："
echo "     adb pair 127.0.0.1:<配对端口>"
echo "     adb connect 127.0.0.1:<连接端口>"
echo "     adb devices"
echo "  2) 测试 Bark 推送：  ${PYTHON_BIN} -m src.ui_auto.runner --test-bark"
echo "  3) 首次验证实跑：    bash ${PROJECT_DIR}/scripts/termux/run_daily.sh --force"
echo "  4) 启动定时守护：    crond && crontab -e"
