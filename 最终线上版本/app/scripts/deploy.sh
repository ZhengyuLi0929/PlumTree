#!/usr/bin/env bash
# ============================================================================
# 同桌的TA · 一键部署脚本（在你自己的电脑上运行，不要在服务器上运行）
#
# 用法：
#   ./scripts/deploy.sh staging    # 部署到测试环境（staging.deskcupid.com）
#   ./scripts/deploy.sh prod       # 部署到正式环境（deskcupid.com）
#   ./scripts/deploy.sh prod --skip-staging-check   # 紧急旁路（见下）
#
# 流程（写死，不允许自由发挥）：
#   1. 本地构建：npm run build + npm run build:ops
#      （前端打包 + 后端整体打包成 dist/boot.js，服务器上零 npm install、零构建）
#   2. 生成版本号（时间戳+内容哈希），写入 dist/BUILD_ID
#   3. 部署 prod 前强制检查：staging 正在运行的版本必须 == 本地刚构建的版本，
#      否则拒绝上线——「先在测试环境验证，再一键上线」是纪律，不是建议。
#      只有线上着火、staging 又恰好不可用时，才允许 --skip-staging-check 旁路。
#   4. 打包 tar（排除 node_modules/.git/.env/data/match_data/种子密码 CSV 等），
#      scp 到服务器 /tmp，再 ssh 执行 scripts/remote-deploy.sh 完成切换。
#      真正的解压、切换、健康检查、回滚逻辑都在 remote-deploy.sh 里（随代码版本化）。
#
# 首次使用前需要做一次性的服务器初始化：把 scripts/server-bootstrap.sh 传到服务器执行
# （详见 DEPLOY.md「一次性初始化」章节）。它做的事：
#   - 照片从代码目录搬到独立数据目录 /opt/tongzhuo-data/photos（代码与数据分离）
#   - 建立 releases/ 目录结构与 current 符号链接（原子切换、可回滚）
#   - 创建 staging 实例（独立端口 3100、独立数据库 deskmate_staging、独立照片目录）
#
# 需要本机具备：node/npm（构建用）、ssh/scp 免密登录 ubuntu@服务器
# （一次性执行 ssh-copy-id ubuntu@119.28.26.250 即可；否则每次部署会提示输密码）
# ============================================================================
set -euo pipefail

# ---------- 写死的服务器与目录配置（改服务器只需要改这里） ----------
SERVER_HOST="119.28.26.250"
SERVER_USER="ubuntu"
SERVER="${SERVER_USER}@${SERVER_HOST}"
PROD_URL="https://deskcupid.com"
STAGING_URL="https://staging.deskcupid.com"

# ---------- 参数解析 ----------
TARGET="${1:-}"
SKIP_STAGING_CHECK=0
for arg in "$@"; do
  [ "$arg" = "--skip-staging-check" ] && SKIP_STAGING_CHECK=1
done

if [ "$TARGET" != "staging" ] && [ "$TARGET" != "prod" ]; then
  echo "用法: $0 <staging|prod> [--skip-staging-check]"
  exit 1
fi

# 切到项目根目录（本脚本位于 scripts/ 下）
cd "$(dirname "$0")/.."

echo "==> [1/6] 本地构建（vite + esbuild 全量打包）"
npm run build
npm run build:ops

echo "==> [2/6] 生成版本号"
# 版本号 = 时间戳 + dist 内容哈希前 8 位（同一份代码构建出的版本号后缀相同，便于核对）
DIST_HASH=$(find dist -type f -not -name BUILD_ID | sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-8)
VERSION="$(date +%Y%m%d-%H%M%S)-${DIST_HASH}"
echo "${VERSION}" > dist/BUILD_ID
echo "    版本: ${VERSION}"

# ---------- prod 强制关卡：staging 必须已经跑着同一份代码 ----------
if [ "$TARGET" = "prod" ] && [ "$SKIP_STAGING_CHECK" != "1" ]; then
  echo "==> [3/6] 检查测试环境是否已验证同一版本"
  STAGING_BUILD=$(curl -sf --max-time 10 "${STAGING_URL}/api/health" | grep -o '"buildId":"[^"]*"' | cut -d'"' -f4 || true)
  if [ -z "${STAGING_BUILD}" ]; then
    echo "❌ 连不上测试环境（${STAGING_URL}）。"
    echo "   如果测试环境还没搭好：先在服务器上跑一次 scripts/server-bootstrap.sh。"
    echo "   如果确实紧急（线上着火），加 --skip-staging-check 旁路本检查。"
    exit 1
  fi
  # 比对哈希后缀：时间戳必然不同（两次构建），内容哈希相同才算同一份代码
  LOCAL_HASH="${VERSION##*-}"
  STAGING_HASH="${STAGING_BUILD##*-}"
  if [ "${LOCAL_HASH}" != "${STAGING_HASH}" ]; then
    echo "❌ 测试环境跑的版本（${STAGING_BUILD}）和本地构建（${VERSION}）内容不一致。"
    echo "   请先 ./scripts/deploy.sh staging，在测试环境验证通过后再上 prod。"
    echo "   紧急情况下用 --skip-staging-check 旁路。"
    exit 1
  fi
  echo "    ✅ 测试环境版本一致（内容哈希 ${STAGING_HASH}）"
else
  echo "==> [3/6] （staging 部署或已旁路）跳过版本一致性检查"
fi

echo "==> [4/6] 打包"
TARBALL="/tmp/tongzhuo-${VERSION}.tar.gz"
# 排除清单（写死，锚定在包根目录 ./ 下，防止误伤 src/data 等同名目录）：
#   node_modules  —— 服务器零依赖，后端已整体打包进 dist/boot.js
#   .git .env     —— 版本库与本地密钥
#   data match_data —— 用户数据/匹配中间产物，永远不上传、永不覆盖服务器上的数据
#   种子用户初始密码 CSV —— 敏感，只在本地保管
#   dist 里旧 BUILD_ID 已被新的覆盖，dist 本身要带上（服务器直接运行 dist）
tar czf "${TARBALL}" \
  --exclude=./node_modules \
  --exclude=./.git \
  --exclude=./.env \
  --exclude=./data \
  --exclude=./match_data \
  --exclude="./种子用户初始密码_2026-10-12.csv" \
  --exclude=./.DS_Store \
  --exclude=./tsconfig.tsbuildinfo \
  .
echo "    包大小: $(du -h "${TARBALL}" | cut -f1)"

echo "==> [5/6] 上传到服务器"
scp "${TARBALL}" "${SERVER}:/tmp/"
# 远端执行脚本也随包版本化：先从 tar 里解出 remote-deploy.sh，再以它为准执行
ssh "${SERVER}" "tar xzf /tmp/tongzhuo-${VERSION}.tar.gz -O ./scripts/remote-deploy.sh > /tmp/remote-deploy-${VERSION}.sh && chmod +x /tmp/remote-deploy-${VERSION}.sh"

echo "==> [6/6] 服务器端切换（解压 → 原子切换 → 健康检查 → 失败自动回滚）"
ssh "${SERVER}" "bash /tmp/remote-deploy-${VERSION}.sh ${TARGET} ${VERSION} /tmp/tongzhuo-${VERSION}.tar.gz"

echo ""
echo "✅ 部署完成：${TARGET} ← ${VERSION}"
if [ "$TARGET" = "staging" ]; then
  echo "   请到 ${STAGING_URL} 验证；确认没问题后运行 ./scripts/deploy.sh prod 上线。"
else
  echo "   线上地址：${PROD_URL}"
fi
