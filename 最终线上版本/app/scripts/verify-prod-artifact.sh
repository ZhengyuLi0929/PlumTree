#!/usr/bin/env bash
# 正式环境发布硬门禁：只要 prod 产物含测试能力标识，整个发布立即失败。
set -euo pipefail
PROD_DIST="${1:-dist-prod}"
if [ ! -f "$PROD_DIST/boot.js" ] || [ ! -f "$PROD_DIST/public/index.html" ]; then
  echo "拒绝：正式环境独立产物不完整（$PROD_DIST）" >&2
  exit 20
fi
for pattern in \
  memberSimStart memberSimNextDay memberSimReset \
  x-tz-sim staging-auth deploy-approval /api/promote \
  tz_staging_session STAGING_USERNAME STAGING_PASSWORD \
  开启时间模拟 进入下一天 回到本周二; do
  if grep -R -q -F -- "$pattern" "$PROD_DIST"; then
    echo "拒绝：正式环境产物包含测试能力标识：$pattern" >&2
    exit 21
  fi
done
echo "正式环境产物隔离检查通过：$PROD_DIST"
