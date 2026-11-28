#!/usr/bin/env bash
# ============================================================================
# 同桌的TA · 服务器端发布脚本（由本地 scripts/deploy.sh 自动调用，不要手动改流程）
#
# 参数：remote-deploy.sh <staging|prod> <版本号> <tar包路径>
#
# 设计原则（血泪教训换来的，2026-10-21 照片事故）：
#   1. 每次发布解压到一个全新的 releases/<版本号>/ 目录，绝不「就地覆盖」正在运行的目录。
#   2. 切换靠 current 符号链接原子完成：ln -s 到临时名再 mv -T 改名，任一时刻链接都有效。
#   3. 本脚本绝不触碰数据目录（/opt/tongzhuo-data）。照片、数据库都不在发布目录里。
#   4. 切换后健康检查失败 → 自动把符号链接切回旧版本并重启（自动回滚）。
#   5. 只保留最近 5 个 release，更老的自动清理（只清理 releases/ 内部）。
#
# 目录结构（服务器初始化脚本 server-bootstrap.sh 建立）：
#   /opt/tongzhuo/                       ← prod 代码根
#     releases/<版本号>/                  ← 每次发布一个目录（含 dist/ 构建产物）
#     current -> releases/<版本号>        ← 符号链接，systemd 服务的运行目录
#   /opt/tongzhuo-data/photos/           ← prod 用户照片（与代码完全分离）
#   /opt/tongzhuo-staging/               ← staging 代码根（结构同上）
#   /opt/tongzhuo-staging-data/photos/   ← staging 照片目录
# ============================================================================
set -euo pipefail

TARGET="${1:-}"
VERSION="${2:-}"
TARBALL="${3:-}"

if [ "$TARGET" != "staging" ] && [ "$TARGET" != "prod" ]; then
  echo "用法: $0 <staging|prod> <版本号> <tar包路径>"
  exit 1
fi
if [ -z "$VERSION" ] || [ ! -f "$TARBALL" ]; then
  echo "参数错误：版本号为空或 tar 包不存在"
  exit 1
fi

# ---------- 写死的环境映射 ----------
if [ "$TARGET" = "prod" ]; then
  ROOT="/opt/tongzhuo"             # 代码根目录
  SERVICE="tongzhuo"               # systemd 服务名
  PORT=3000                        # 本服务监听端口
  DATA_DIR="/opt/tongzhuo-data"    # 数据目录（照片等，发布绝不触碰）
else
  ROOT="/opt/tongzhuo-staging"
  SERVICE="tongzhuo-staging"
  PORT=3100
  DATA_DIR="/opt/tongzhuo-staging-data"
fi

RELEASES="${ROOT}/releases"
CURRENT="${ROOT}/current"
NEW_DIR="${RELEASES}/${VERSION}"

# ---------- 防呆：数据目录与照片数量基线 ----------
PHOTOS_DIR="${DATA_DIR}/photos"
PHOTO_COUNT_BEFORE=0
if [ -d "$PHOTOS_DIR" ]; then
  PHOTO_COUNT_BEFORE=$(find "$PHOTOS_DIR" -type f | wc -l)
fi
echo "==> 照片基线：${PHOTOS_DIR} 现有 ${PHOTO_COUNT_BEFORE} 个文件（发布流程不会动它，仅记录对比）"

# ---------- 解压到新 release 目录 ----------
echo "==> 解压到 ${NEW_DIR}"
mkdir -p "${NEW_DIR}"
# 全新空目录里解压，天然没有「删除旧文件」的问题——这就是不用 rsync --delete 的原因
tar xzf "${TARBALL}" -C "${NEW_DIR}"

# 双产物边界：prod 只准使用独立的 dist-prod，绝不复用 staging dist。
if [ "${TARGET}" = "prod" ]; then
  bash "${NEW_DIR}/scripts/verify-prod-artifact.sh" "${NEW_DIR}/dist-prod"
  rm -rf "${NEW_DIR}/dist"
  mv "${NEW_DIR}/dist-prod" "${NEW_DIR}/dist"
else
  test -f "${NEW_DIR}/dist/boot.js"
  grep -q -F "memberSimStart" "${NEW_DIR}/dist/boot.js"
fi

# 权限必须在切换前修好：nginx（www-data）需要能进入目录并读静态文件。
# 打包机 umask 077 会让 tar 带来 700 目录；不能等健康检查后再补权限。
chmod 755 "${NEW_DIR}"
chmod -R a+rX "${NEW_DIR}" 2>/dev/null || true

# ---------- 记录旧版本（回滚用） ----------
PREVIOUS=""
if [ -L "${CURRENT}" ]; then
  PREVIOUS=$(readlink -f "${CURRENT}")
fi
echo "==> 当前版本：${PREVIOUS:-（无，首次发布）}"

# ---------- 原子切换符号链接 ----------
echo "==> 切换 current -> ${NEW_DIR}"
ln -sfn "${NEW_DIR}" "${CURRENT}.tmp"
mv -T "${CURRENT}.tmp" "${CURRENT}"

# ---------- 重启服务并健康检查 ----------
echo "==> 重启 ${SERVICE}"
sudo systemctl restart "${SERVICE}"

HEALTH_FILE=$(mktemp "/tmp/tz-health-${TARGET}-${VERSION}-XXXXXX.json")
HEALTH_OK=0
for i in $(seq 1 15); do
  sleep 2
  # 不只看 HTTP 200：还必须返回正确环境和本次版本，防止健康请求落到错误站点。
  if curl -sf --max-time 5 "http://127.0.0.1:${PORT}/api/health" > "$HEALTH_FILE" 2>/dev/null \
    && node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[3],"utf8"));const [target,version]=process.argv.slice(1,3);if(!j.ok||j.env!==target||j.buildId!==version)process.exit(1)' "${TARGET}" "${VERSION}" "$HEALTH_FILE" 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
done

if [ "$HEALTH_OK" != "1" ]; then
  rm -f "$HEALTH_FILE"
  echo "❌ 健康检查失败（30 秒内服务没起来）"
  if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
    echo "==> 自动回滚到 ${PREVIOUS}"
    ln -sfn "${PREVIOUS}" "${CURRENT}.tmp"
    mv -T "${CURRENT}.tmp" "${CURRENT}"
    sudo systemctl restart "${SERVICE}"
    echo "==> 已回滚，请排查新版本问题后重试"
  else
    echo "❌ 没有可回滚的旧版本，请立刻人工排查：sudo journalctl -u ${SERVICE} -n 100"
  fi
  exit 1
fi

echo "==> 健康检查通过：$(cat "$HEALTH_FILE")"
rm -f "$HEALTH_FILE"

# ---------- 照片数量复核（防呆：发布前后必须一致） ----------
if [ -d "$PHOTOS_DIR" ]; then
  PHOTO_COUNT_AFTER=$(find "$PHOTOS_DIR" -type f | wc -l)
  if [ "$PHOTO_COUNT_AFTER" != "$PHOTO_COUNT_BEFORE" ]; then
    echo "❌ 警报：发布前后照片数量不一致（${PHOTO_COUNT_BEFORE} → ${PHOTO_COUNT_AFTER}）！"
    echo "   发布流程理论上不可能触碰照片目录，请立刻人工排查！"
    exit 1
  fi
  echo "==> 照片复核一致（${PHOTO_COUNT_AFTER} 个）✅"
fi

# ---------- 清理旧 release：只保留最近 5 个（只清理 releases/ 内部，绝不碰别处） ----------
cd "${RELEASES}"
ls -1t | tail -n +6 | while read -r old; do
  # 再保险：绝不删除 current 正指向的目录
  if [ "${RELEASES}/${old}" != "$(readlink -f "${CURRENT}")" ]; then
    echo "==> 清理旧版本 ${old}"
    sudo rm -rf "${RELEASES:?}/${old}"
  fi
done

rm -f "${TARBALL}" /tmp/remote-deploy-${VERSION}.sh
echo "✅ ${TARGET} 发布完成：${VERSION}"
