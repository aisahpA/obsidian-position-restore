#!/usr/bin/env bash
set -euo pipefail

# ------------------------------------------------------------------
# vault 目录（vault 根目录）从 reload.local.sh 里读（git-ignored，见 .gitignore）。
# 建一次即可：
#   echo 'VAULT_DIR=/path/to/vault' > reload.local.sh
# 环境变量优先于 reload.local.sh：VAULT_DIR=/path/to/vault bash reload.sh
# 其余（vault 名、插件 id、插件目录）都是推导出来的。
# 默认（prod）→ 生产构建（npm run build，压缩、无 sourcemap）。
# 第一参数 "dev" → 一次性 dev 构建、带内联 sourcemap（同 npm run dev，但不 watch）。
# ------------------------------------------------------------------
# 先记住环境里传进来的值。下面 source reload.local.sh 会无条件覆盖 VAULT_DIR，所以这里
# 存一份，source 完再顶回去 —— 否则 `VAULT_DIR=/别的库 bash reload.sh` 会被文件里的值
# 悄悄盖掉，看着像校验没生效。
VAULT_DIR_FROM_ENV="${VAULT_DIR:-}"

# 项目目录 = 本脚本所在目录（构建产物写到它下面的 "dist"）
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 本地（git-ignored）配置：reload.local.sh 可以设置 VAULT_DIR 等。
if [ -f "$PROJECT_DIR/reload.local.sh" ]; then
  # shellcheck disable=SC1091
  source "$PROJECT_DIR/reload.local.sh"
fi

if [ -n "$VAULT_DIR_FROM_ENV" ]; then
  VAULT_DIR="$VAULT_DIR_FROM_ENV"
fi
VAULT_DIR="${VAULT_DIR:-}"

if [ -z "${VAULT_DIR:-}" ]; then
  echo "Error: VAULT_DIR is not set." >&2
  echo "Create reload.local.sh (git-ignored) with:" >&2
  echo "  echo 'VAULT_DIR=/path/to/vault' > reload.local.sh" >&2
  echo "or run: VAULT_DIR=/path/to/vault bash reload.sh" >&2
  exit 1
fi

# 路径写错了要在**动任何东西之前**就停下：这个脚本绝不替任何人创建 vault，往里写一个
# 新的 .obsidian/plugins/ 只会留下一个看着像真库的空壳。目录不存在、或填的不是目录，
# 都算写错（顺手把末尾的斜杠去掉，好让 basename 拿到真的库名）。
if [ ! -d "$VAULT_DIR" ]; then
  echo "Error: VAULT_DIR is not an existing directory: $VAULT_DIR" >&2
  echo "Fix VAULT_DIR in reload.local.sh (or the environment) and retry." >&2
  exit 1
fi
VAULT_DIR="${VAULT_DIR%/}"

VAULT="$(basename "$VAULT_DIR")"
PLUGIN_ID="$(node -p "require('$PROJECT_DIR/manifest.json').id")"
PLUGIN_DIR="$VAULT_DIR/.obsidian/plugins/$PLUGIN_ID"

if ! command -v obsidian >/dev/null 2>&1; then
  echo "Error: obsidian CLI not found. Make sure "Settings > General > Command line interface" is enabled and the command is registered on your PATH." >&2
  exit 1
fi

BUILD_MODE="${1:-prod}"
if [ "$BUILD_MODE" != "prod" ] && [ "$BUILD_MODE" != "dev" ]; then
  echo "Error: unknown build mode '$BUILD_MODE' (expected: prod or dev)." >&2
  exit 1
fi

echo "→ Building plugin ($PLUGIN_ID, mode=$BUILD_MODE) ..."
if [ "$BUILD_MODE" = "dev" ]; then
  node esbuild.config.mjs
else
  npm run build
fi

echo "→ Copying build outputs to $PLUGIN_DIR ..."
# 插件目录（vault 已确认存在、.obsidian/plugins/ 由 Obsidian 自己建好）可以放心补出来：
# 首次往一本新库里装的时候它本来就不存在。注意只补到这一层，往上是库本身，那条不许碰。
mkdir -p "$PLUGIN_DIR"

# `dist/` 就是插件（见 esbuild.config.mjs）：main.js、manifest.json 和构建出的
# 样式表，全部由刚跑完的那次构建产出。项目根只放源码 —— 那里的 styles.css 是手写
# 的那个，注释都还在。
for f in main.js manifest.json styles.css; do
  cp "$PROJECT_DIR/dist/$f" "$PLUGIN_DIR/$f"
done

# 重载这一步在 Obsidian 关着的时候**会一直不返回**，所以套一层：跑在后台，最多等
# RELOAD_TIMEOUT 秒（默认 20），超时就连同它的子进程一起杀掉。
#
# 顺带一提，这个 CLI 的**退出码不可信**：报了 `Vault not found.` / `Missing required
# parameter` 也照样 exit 0，所以结果只能靠 stdout 里有没有 `Reloaded:` 来判断，不能看
# `$?`。真正该确认的事只有一件：Obsidian 到底开没开 —— 开着的进程一定有 app 的锁文件，
# 而这件事不依赖 CLI，比任何一次调用都可靠。
echo "→ Reloading Obsidian plugin $PLUGIN_ID ..."
RELOAD_TIMEOUT="${RELOAD_TIMEOUT:-20}"
RELOAD_LOG="$(mktemp -t obsidian-reload)"
obsidian plugin:reload "vault=$VAULT" "id=$PLUGIN_ID" >"$RELOAD_LOG" 2>&1 &
CLI_PID=$!
(
  sleep "$RELOAD_TIMEOUT"
  kill -TERM "$CLI_PID" 2>/dev/null && \
    echo "timeout" >"$RELOAD_LOG.aborted"
) &
WATCHDOG_PID=$!

# set -e 会在 wait 返回非零时直接结束脚本，所以这一段临时关掉它。
set +e
wait "$CLI_PID"
CLI_STATUS=$?
set -e
kill "$WATCHDOG_PID" 2>/dev/null || true
wait "$WATCHDOG_PID" 2>/dev/null || true

# 顺手清掉可能还挂在后台的 CLI（SIGTERM 之后它不退的时候）。没有子进程时报错，忽略。
pkill -P "$CLI_PID" 2>/dev/null || true
kill -KILL "$CLI_PID" 2>/dev/null || true

if [ -f "$RELOAD_LOG.aborted" ]; then
  echo "Error: reload did not answer within ${RELOAD_TIMEOUT}s. Obsidian is probably not running: start it and retry." >&2
  echo "  The build is already copied to $PLUGIN_DIR, so launching Obsidian will load it." >&2
  echo "  Set RELOAD_TIMEOUT=<seconds> to wait longer." >&2
  rm -f "$RELOAD_LOG" "$RELOAD_LOG.aborted"
  exit 1
fi

if ! grep -q '^Reloaded:' "$RELOAD_LOG"; then
  echo "Error: reload failed. Obsidian said:" >&2
  sed 's/^/  /' "$RELOAD_LOG" >&2
  rm -f "$RELOAD_LOG"
  exit 1
fi
rm -f "$RELOAD_LOG"

echo "✓ Built and reloaded."