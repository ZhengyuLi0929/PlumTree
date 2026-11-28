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
#   1. 强制本地门禁：npm run check + npm run test:all，失败则不构建、不上传。
#   2. 本地构建：npm run build + npm run build:ops
#      （前端打包 + 后端整体打包成 dist/boot.js，服务器上零 npm install、零构建）
#   3. 生成版本号（时间戳+内容哈希），写入 dist/BUILD_ID
#   4. 部署 prod 前强制检查：staging 正在运行同一内容版本，且已有该版本的人工验收记录。
#      验收人在 https://staging.deskcupid.com/deploy-check 实际测试后点击「通过」。
#      小团队暂时保留 --skip-staging-check 作为紧急旁路，使用它会同时跳过版本和验收检查。
#   5. 打包 tar（排除 node_modules/.git/.env/data/match_data/种子密码 CSV/含密钥文档等），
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

echo "==> [1/7] 强制类型检查与完整回归测试"
npm run check
npm run test:all

echo "==> [2/7] 本地构建 staging / prod 双产物并检查物理隔离"
npm run build:pair
npm run build:ops
bash scripts/verify-prod-artifact.sh dist-prod
# staging 必须仍含测试能力，防止误把两个目标都构建成 prod。
grep -R -q -F "memberSimStart" dist/boot.js
grep -R -q -F "/api/staging-auth" dist/boot.js

echo "==> [3/7] 生成版本号"
# 同一版本号同时绑定 staging dist 与 prod dist-prod，验收不可只覆盖其中一套。
DIST_HASH=$(find dist dist-prod -type f -not -name BUILD_ID | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-8)
VERSION="$(date +%Y%m%d-%H%M%S)-${DIST_HASH}"
echo "${VERSION}" > dist/BUILD_ID
echo "${VERSION}" > dist-prod/BUILD_ID
echo "    版本: ${VERSION}"

# ---------- prod 强制关卡：staging 同版本 + 该版本已人工验收 ----------
if [ "$TARGET" = "prod" ] && [ "$SKIP_STAGING_CHECK" != "1" ]; then
  echo "==> [4/7] 检查测试环境版本与人工验收记录"
  # 通过服务器本机读取健康信息，不依赖公网域名，也不会被 staging Basic Auth 阻断。
  STAGING_HEALTH=$(ssh "${SERVER}" "curl -sf --max-time 10 http://127.0.0.1:3100/api/health" 2>/dev/null || true)
  STAGING_BUILD=$(printf '%s' "${STAGING_HEALTH}" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);if(!j.ok||j.env!=="staging")process.exit(1);process.stdout.write(j.buildId)}catch{process.exit(1)}})' 2>/dev/null || true)
  if [ -z "${STAGING_BUILD}" ]; then
    echo "❌ 无法确认 staging 服务健康，或健康接口返回的不是 staging 环境。"
    echo "   紧急情况下可按团队约定加 --skip-staging-check 旁路。"
    exit 1
  fi

  # 比对哈希后缀：时间戳必然不同（两次构建），内容哈希相同才算同一批代码。
  LOCAL_HASH="${VERSION##*-}"
  STAGING_HASH="${STAGING_BUILD##*-}"
  if [ "${LOCAL_HASH}" != "${STAGING_HASH}" ]; then
    echo "❌ 测试环境跑的版本（${STAGING_BUILD}）和本地构建（${VERSION}）内容不一致。"
    echo "   请先 ./scripts/deploy.sh staging，再在测试环境验收。"
    exit 1
  fi
  echo "    ✅ 测试环境版本一致（内容哈希 ${STAGING_HASH}）"

  # 验收文件由 staging 的 /deploy-check 页面写入，记录与内容哈希绑定。
  APPROVAL_JSON=$(ssh "${SERVER}" "cat /opt/tongzhuo-staging-data/deploy-approval.json 2>/dev/null" || true)
  APPROVAL_INFO=$(printf '%s' "${APPROVAL_JSON}" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const a=JSON.parse(s);if(a.buildHash!==process.argv[1]||!a.approvedBy||!a.approvedAt||Number.isNaN(Date.parse(a.approvedAt)))process.exit(1);process.stdout.write(`${a.approvedBy}（${a.authUser||"unknown"}）@ ${a.approvedAt}`)}catch{process.exit(1)}})' "${LOCAL_HASH}" 2>/dev/null || true)
  if [ -z "${APPROVAL_INFO}" ]; then
    echo "❌ 当前内容版本没有有效的 staging 人工验收记录。"
    echo "   请打开 ${STAGING_URL}/deploy-check，实际测试后点击「通过本次版本验收」。"
    exit 1
  fi
  echo "    ✅ 人工验收记录：${APPROVAL_INFO}"
else
  echo "==> [4/7] （staging 部署或已旁路）跳过生产版本与验收检查"
fi

echo "==> [5/7] 打包"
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
  --exclude=./DEPLOY.md \
  --exclude="./种子用户初始密码_2026-10-12.csv" \
  --exclude=./.DS_Store \
  --exclude=./tsconfig.tsbuildinfo \
  .
echo "    包大小: $(du -h "${TARBALL}" | cut -f1)"

echo "==> [6/7] 上传到服务器"
scp "${TARBALL}" "${SERVER}:/tmp/"
# 远端执行脚本也随包版本化：先从 tar 里解出 remote-deploy.sh，再以它为准执行
ssh "${SERVER}" "tar xzf /tmp/tongzhuo-${VERSION}.tar.gz -O ./scripts/remote-deploy.sh > /tmp/remote-deploy-${VERSION}.sh && chmod +x /tmp/remote-deploy-${VERSION}.sh"

echo "==> [7/7] 服务器端切换（解压 → 原子切换 → 健康检查 → 失败自动回滚）"
ssh "${SERVER}" "bash /tmp/remote-deploy-${VERSION}.sh ${TARGET} ${VERSION} /tmp/tongzhuo-${VERSION}.tar.gz"

echo ""
echo "✅ 部署完成：${TARGET} ← ${VERSION}"
if [ "$TARGET" = "staging" ]; then
  echo "   请到 ${STAGING_URL} 验证，并在 ${STAGING_URL}/deploy-check 提交验收。"
  echo "   当前版本验收通过后，再运行 ./scripts/deploy.sh prod 上线。"
else
  echo "   线上地址：${PROD_URL}"
fi
