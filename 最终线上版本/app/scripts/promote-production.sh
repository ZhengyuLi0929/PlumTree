#!/usr/bin/env bash
# 只允许把「当前正在 staging 运行、内容未变且已人工验收」的同一产物提升到 prod。
# 固定参数、固定路径；不接受命令、目录、环境文件或任意脚本作为输入。
set -euo pipefail

BUILD_ID="${1:-}"
if [[ ! "$BUILD_ID" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ ]]; then
  echo "拒绝：版本号格式不正确" >&2
  exit 2
fi

exec 9>/opt/tongzhuo-data/promote.lock
if ! flock -n 9; then
  echo "已有生产发布任务正在进行，请稍后刷新状态" >&2
  exit 3
fi

STAGING_ROOT="/opt/tongzhuo-staging"
EXPECTED_DIR="${STAGING_ROOT}/releases/${BUILD_ID}"
CURRENT_DIR=$(readlink -f "${STAGING_ROOT}/current")
if [[ "$CURRENT_DIR" != "$EXPECTED_DIR" || ! -d "$EXPECTED_DIR" ]]; then
  echo "拒绝：请求版本不是 staging 当前运行版本" >&2
  exit 4
fi

HEALTH=$(curl -sf --max-time 10 http://127.0.0.1:3100/api/health)
HEALTH_JSON="$HEALTH" python3 - "$BUILD_ID" <<'PY'
import json, sys, os
h = json.loads(os.environ["HEALTH_JSON"])
if not h.get("ok") or h.get("env") != "staging" or h.get("buildId") != sys.argv[1]:
    raise SystemExit("拒绝：staging 健康信息与请求版本不一致")
PY

EXPECTED_HASH="${BUILD_ID##*-}"
ACTUAL_HASH=$(cd "$EXPECTED_DIR" && find dist dist-prod -type f -not -name BUILD_ID | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-8)
if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
  echo "拒绝：staging/prod 双产物在验收后发生变化" >&2
  exit 5
fi
bash "$EXPECTED_DIR/scripts/verify-prod-artifact.sh" "$EXPECTED_DIR/dist-prod"

APPROVAL_JSON=$(sudo cat /opt/tongzhuo-staging-data/deploy-approval.json)
APPROVED_BY=$(APPROVAL_JSON="$APPROVAL_JSON" python3 - "$EXPECTED_HASH" <<'PY'
import json, sys, datetime, os
a = json.loads(os.environ["APPROVAL_JSON"])
if a.get("buildHash") != sys.argv[1] or not a.get("approvedBy") or not a.get("approvedAt"):
    raise SystemExit("拒绝：当前内容版本没有有效人工验收")
datetime.datetime.fromisoformat(a["approvedAt"].replace("Z", "+00:00"))
print(a["approvedBy"])
PY
)

PROD_HEALTH=$(curl -sf --max-time 10 http://127.0.0.1:3000/api/health || true)
if PROD_HEALTH_JSON="$PROD_HEALTH" python3 - "$BUILD_ID" <<'PY'
import json, sys, os
try:
    h = json.loads(os.environ.get("PROD_HEALTH_JSON", ""))
except Exception:
    raise SystemExit(1)
raise SystemExit(0 if h.get("ok") and h.get("env") == "prod" and h.get("buildId") == sys.argv[1] else 1)
PY
then
  echo "PROD_PROMOTE_OK ${BUILD_ID}（当前已是该版本）"
  exit 0
fi

TARBALL="/tmp/tongzhuo-promote-${BUILD_ID}.tar.gz"
trap 'rm -f "$TARBALL"' EXIT
# 只打包已核验的 staging release；其中没有 .env、数据库、照片或 reviewer 凭据。
tar czf "$TARBALL" -C "$EXPECTED_DIR" .
bash /usr/local/sbin/tongzhuo-remote-deploy prod "$BUILD_ID" "$TARBALL"

printf '%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$BUILD_ID" "$EXPECTED_HASH" "$APPROVED_BY" >> /opt/tongzhuo-data/promotions.log
echo "PROD_PROMOTE_OK ${BUILD_ID}"
