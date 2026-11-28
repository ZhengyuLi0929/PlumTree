#!/usr/bin/env bash
# ============================================================================
# 同桌的TA · 服务器一次性初始化脚本（在服务器上以 ubuntu 用户运行一次）
#
# 运行方法：
#   chmod +x server-bootstrap.sh && ./server-bootstrap.sh
#
# 幂等：每一步都先做检查，已经做好的会跳过，可以安全地重复运行。
#
# 做的事（每步都有中文注释，跟着读就能看懂）：
#   A. 照片搬家：/opt/tongzhuo/app/data/photos → /opt/tongzhuo-data/photos
#      （复制 → 校验数量与字节数一致 → 把旧目录改名留底，绝不直接删除）
#      目的：代码目录和用户数据目录彻底分离，发布流程永远碰不到照片。
#   B. 生产环境改成 releases 目录结构 + current 符号链接（原子切换、可回滚）。
#   C. 更新 systemd 服务与 nginx 配置指向 current（改前自动备份原文件）。
#   D. 配置免密 sudo：只允许 ubuntu 用户重启 tongzhuo 相关服务（部署脚本要用）。
#   E. 搭建 staging 测试环境：独立目录、独立端口 3100、独立数据库 deskmate_staging、
#      独立照片目录、独立 systemd 服务 tongzhuo-staging、nginx 站点 staging.deskcupid.com。
#   F. 更新每晚备份脚本里的路径（如果存在 /root/backups/nightly.sh）。
#
# 运行后还需要人工做的两件事（脚本结束时会再提醒）：
#   1. DNS 加 A 记录：staging.deskcupid.com → 本服务器 IP，然后运行
#      sudo certbot --nginx -d staging.deskcupid.com  申请 HTTPS 证书。
#   2.（可选，推荐）腾讯云 COS 开桶，把 COS_* 配置写进 /etc/tongzhuo/env，
#      然后 cd /opt/tongzhuo/current && node dist/migrate-photos.mjs 迁移历史照片。
# ============================================================================
set -euo pipefail

SERVER_IP="119.28.26.250"
APP_OLD="/opt/tongzhuo/app"          # 旧的代码目录（代码+数据混在一起的时代）
PROD_ROOT="/opt/tongzhuo"            # 新的生产代码根（releases/ + current）
PROD_DATA="/opt/tongzhuo-data"       # 生产数据根（照片等，与代码分离）
STG_ROOT="/opt/tongzhuo-staging"     # 测试环境代码根
STG_DATA="/opt/tongzhuo-staging-data"   # 测试环境数据根
ENV_FILE="/etc/tongzhuo/env"
STG_ENV_FILE="/etc/tongzhuo/staging-env"
TS=$(date +%Y%m%d-%H%M%S)

echo "=========================================================="
echo " 同桌的TA 服务器初始化  ${TS}"
echo "=========================================================="

# ---------- A. 照片搬家：代码目录 → 独立数据目录 ----------
echo ""
echo "==> [A] 照片目录搬家（复制 → 校验 → 旧目录改名留底）"
# /opt 属 root：新建顶层目录要 sudo，建完立刻交还 ubuntu（后续发布流程都以 ubuntu 身份跑）
sudo mkdir -p "${PROD_DATA}/photos"
sudo chown -R ubuntu:ubuntu "${PROD_DATA}"
OLD_PHOTOS="${APP_OLD}/data/photos"
if [ -d "${OLD_PHOTOS}" ] && [ ! -L "${OLD_PHOTOS}" ]; then
  # 复制（-a 保留权限与时间戳），不是移动——移动失败会丢一半，复制不会
  cp -a "${OLD_PHOTOS}/." "${PROD_DATA}/photos/"
  # 校验：文件数量与总字节数必须完全一致
  OLD_COUNT=$(find "${OLD_PHOTOS}" -type f | wc -l)
  NEW_COUNT=$(find "${PROD_DATA}/photos" -type f | wc -l)
  OLD_BYTES=$(find "${OLD_PHOTOS}" -type f -exec stat -c %s {} + | awk '{s+=$1} END {print s+0}')
  NEW_BYTES=$(find "${PROD_DATA}/photos" -type f -exec stat -c %s {} + | awk '{s+=$1} END {print s+0}')
  if [ "${OLD_COUNT}" != "${NEW_COUNT}" ] || [ "${OLD_BYTES}" != "${NEW_BYTES}" ]; then
    echo "❌ 校验失败：旧目录 ${OLD_COUNT} 个文件/${OLD_BYTES}B，新目录 ${NEW_COUNT} 个文件/${NEW_BYTES}B"
    echo "   已中止。旧目录原样未动，请人工排查后重跑。"
    exit 1
  fi
  # 校验通过：旧目录改名留底（不删除！确认线上无碍后可手动删）。
  # 注意 /opt/tongzhuo/app 属 root，目录内任何增删改名都要 sudo
  sudo mv "${OLD_PHOTOS}" "${OLD_PHOTOS}.migrated-${TS}"
  # 关键兜底：当前正在跑的是旧代码，它不认识 PHOTOS_DIR，只会读 <运行目录>/data/photos。
  # 立刻放一个软链接指向新数据目录，保证「初始化完成、新代码部署前」这段时间照片照常可访问。
  sudo ln -sfn "${PROD_DATA}/photos" "${OLD_PHOTOS}"
  echo "    ✅ ${NEW_COUNT} 张照片（${NEW_BYTES} 字节）已就位；旧目录改名为 data/photos.migrated-${TS}，原路径以软链接兜底"
else
  echo "    （旧照片目录不存在，跳过——可能已迁移过）"
fi
# 环境变量指向新照片目录（追加，不覆盖已有配置）
if ! sudo grep -q "^PHOTOS_DIR=" "${ENV_FILE}"; then
  echo "PHOTOS_DIR=${PROD_DATA}/photos" | sudo tee -a "${ENV_FILE}" > /dev/null
  echo "    ✅ 已向 ${ENV_FILE} 追加 PHOTOS_DIR"
fi
if ! sudo grep -q "^TZ_ENV=" "${ENV_FILE}"; then
  echo "TZ_ENV=prod" | sudo tee -a "${ENV_FILE}" > /dev/null
fi

# ---------- B. 生产环境：releases 结构 + current 符号链接 ----------
echo ""
echo "==> [B] 生产环境切换到 releases 目录结构"
# /opt/tongzhuo 顶层属 root：先只把顶层目录本身交还 ubuntu（不递归，app/ 内部暂保持原样），
# 这样以后每次发布（remote-deploy.sh 以 ubuntu 身份跑）才能在 releases/ 里建目录
sudo chown ubuntu:ubuntu "${PROD_ROOT}"
mkdir -p "${PROD_ROOT}/releases"
if [ -d "${APP_OLD}" ] && [ ! -L "${PROD_ROOT}/current" ]; then
  # 复制（不是移动）现有代码为第一个 release：旧目录在整个初始化期间保持原样，
  # systemd/nginx 配置改好之前，服务无论从哪个路径跑都不断线。
  # 用 sudo tar 打包流复制：root 拥有的文件也能读；排除 node_modules（dist/boot.js 运行零依赖）、
  # .env（密钥不进 release）、搬迁留底的旧照片目录（保留 data/photos 软链接本身，供旧代码兜底读取）
  mkdir -p "${PROD_ROOT}/releases/initial-${TS}"
  sudo tar cf - --exclude=./node_modules --exclude=./.env --exclude="./data/photos.migrated-*" -C "${APP_OLD}" . \
    | tar xf - -C "${PROD_ROOT}/releases/initial-${TS}"
  ln -sfn "${PROD_ROOT}/releases/initial-${TS}" "${PROD_ROOT}/current"
  echo "    ✅ 旧代码已复制为 releases/initial-${TS}，current 已指向它（旧目录暂保留，验证无碍后可删）"
else
  echo "    （current 符号链接已存在，跳过）"
fi

# ---------- C. systemd 与 nginx 指向 current ----------
echo ""
echo "==> [C] systemd / nginx 改指 current（改前自动备份）"
UNIT="/etc/systemd/system/tongzhuo.service"
if [ -f "${UNIT}" ] && grep -q "${APP_OLD}" "${UNIT}"; then
  sudo cp -a "${UNIT}" "${UNIT}.bak-${TS}"
  # 只替换路径，其它（端口、用户、环境文件）原样保留
  sudo sed -i "s#${APP_OLD}#${PROD_ROOT}/current#g" "${UNIT}"
  sudo systemctl daemon-reload
  sudo systemctl restart tongzhuo
  echo "    ✅ systemd 单元已指向 ${PROD_ROOT}/current（备份：${UNIT}.bak-${TS}）"
else
  echo "    （systemd 单元无需修改或不存在，跳过）"
fi
# nginx：找到引用了旧目录的站点配置，替换路径后先 nginx -t 再 reload，失败自动还原
for conf in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -f "$conf" ] || continue
  if grep -q "${APP_OLD}" "$conf" 2>/dev/null; then
    sudo cp -a "$conf" "$conf.bak-${TS}"
    # --follow-symlinks：sites-enabled 里是指向 sites-available 的软链接，直接改目标文件，不把链接替换成实体文件
    sudo sed -i --follow-symlinks "s#${APP_OLD}#${PROD_ROOT}/current#g" "$conf"
    if sudo nginx -t > /dev/null 2>&1; then
      sudo systemctl reload nginx
      echo "    ✅ nginx 配置 $conf 已指向 current 并 reload"
    else
      sudo mv "$conf.bak-${TS}" "$conf"
      sudo systemctl reload nginx || true
      echo "    ❌ nginx 新配置校验失败，已还原 $conf（备份仍在 $conf.bak-${TS} 旁边的原件）"
    fi
  fi
done

# ---------- D. 免密 sudo：只允许重启本项目的两个服务 ----------
echo ""
echo "==> [D] 配置部署所需的免密 sudo（仅限 systemctl restart tongzhuo*）"
SUDOERS="/etc/sudoers.d/tongzhuo"
if [ ! -f "${SUDOERS}" ]; then
  echo "ubuntu ALL=(root) NOPASSWD: /bin/systemctl restart tongzhuo, /bin/systemctl restart tongzhuo-staging, /usr/bin/systemctl restart tongzhuo, /usr/bin/systemctl restart tongzhuo-staging" | sudo tee "${SUDOERS}" > /dev/null
  sudo chmod 440 "${SUDOERS}"
  sudo visudo -cf "${SUDOERS}" > /dev/null
  echo "    ✅ 已配置（仅放行两条 restart 命令，其它 sudo 仍需密码）"
else
  echo "    （已存在，跳过）"
fi

# ---------- E. staging 测试环境 ----------
echo ""
echo "==> [E] 搭建 staging 测试环境"
sudo mkdir -p "${STG_ROOT}/releases" "${STG_DATA}/photos"
sudo chown -R ubuntu:ubuntu "${STG_ROOT}" "${STG_DATA}"

# E1. 独立数据库 deskmate_staging：库用户从生产 DATABASE_URL 里解析
DB_URL=$(sudo grep "^DATABASE_URL=" "${ENV_FILE}" | head -1 | cut -d= -f2-)
DB_USER=$(echo "${DB_URL}" | sed -n 's#.*//\([^:]*\):.*#\1#p')
if [ -n "${DB_USER}" ]; then
  sudo mysql -e "CREATE DATABASE IF NOT EXISTS deskmate_staging CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  # 先授权 localhost（生产的 DATABASE_URL 走本机，用户一定在 localhost 上）。
  # 注意顺序不能反：MariaDB 下 GRANT 给不存在的 用户@'%' 会自动创建一个无密码用户，是安全漏洞。
  sudo mysql -e "GRANT ALL PRIVILEGES ON deskmate_staging.* TO '${DB_USER}'@'localhost'; FLUSH PRIVILEGES;"
  echo "    ✅ 数据库 deskmate_staging 已就绪（用户 ${DB_USER}@localhost）"
else
  echo "    ❌ 没从 DATABASE_URL 解析出数据库用户，请手动建库 deskmate_staging"
fi

# E2. staging 环境文件：复制生产配置，替换库名/端口/照片目录/环境标记
if [ ! -f "${STG_ENV_FILE}" ]; then
  sudo cp -a "${ENV_FILE}" "${STG_ENV_FILE}"
  sudo sed -i "s#^DATABASE_URL=\(.*\)/[^/]*\$#DATABASE_URL=\1/deskmate_staging#" "${STG_ENV_FILE}"
  # 照片目录：有就替换，没有就追加（staging 用独立目录，与生产照片隔离）
  if sudo grep -q "^PHOTOS_DIR=" "${STG_ENV_FILE}"; then
    sudo sed -i "s#^PHOTOS_DIR=.*#PHOTOS_DIR=${STG_DATA}/photos#" "${STG_ENV_FILE}"
  else
    echo "PHOTOS_DIR=${STG_DATA}/photos" | sudo tee -a "${STG_ENV_FILE}" > /dev/null
  fi
  if sudo grep -q "^TZ_ENV=" "${STG_ENV_FILE}"; then
    sudo sed -i "s#^TZ_ENV=.*#TZ_ENV=staging#" "${STG_ENV_FILE}"
  else
    echo "TZ_ENV=staging" | sudo tee -a "${STG_ENV_FILE}" > /dev/null
  fi
  echo "PORT=3100" | sudo tee -a "${STG_ENV_FILE}" > /dev/null
  # 安全红线：staging 必须剥离企业微信客服与短信密钥——
  # 否则 staging 实例会和生产抢收同一个微信客服会话的消息，写进测试库，等于截胡线上用户消息；
  # 短信密钥留着则可能重复发短信。LLM key 只是 API 调用凭证，无状态、可以共用。
  sudo sed -i '/^WECOM_/d; /^ALIYUN_/d; /^SMS_/d; /^TENCENT_/d' "${STG_ENV_FILE}"
  sudo chmod 600 "${STG_ENV_FILE}"
  # 兜底校验：staging 的 DATABASE_URL 必须指向 deskmate_staging，否则 staging 会读写生产库！
  if ! sudo grep -q "^DATABASE_URL=.*/deskmate_staging" "${STG_ENV_FILE}"; then
    echo "    ❌ staging 的 DATABASE_URL 没能切到 deskmate_staging，已中止（staging 不会启动，生产不受影响）"
    exit 1
  fi
  echo "    ✅ ${STG_ENV_FILE} 已创建（库=deskmate_staging，端口=3100，已剥离企微/短信密钥）"
else
  echo "    （staging 环境文件已存在，跳过）"
fi

# E3. staging systemd 服务：从生产单元派生，只换路径与环境文件
STG_UNIT="/etc/systemd/system/tongzhuo-staging.service"
if [ ! -f "${STG_UNIT}" ] && [ -f "${UNIT}" ]; then
  sudo sed -e "s#${PROD_ROOT}/current#${STG_ROOT}/current#g" \
           -e "s#${APP_OLD}#${STG_ROOT}/current#g" \
           -e "s#${ENV_FILE}#${STG_ENV_FILE}#g" \
           "${UNIT}" | sudo tee "${STG_UNIT}" > /dev/null
  sudo systemctl daemon-reload
  sudo systemctl enable tongzhuo-staging
  echo "    ✅ systemd 服务 tongzhuo-staging 已创建并设为开机自启"
fi

# E4. staging 第一个 release：直接复制生产当前版本，让测试环境立刻能跑
if [ ! -L "${STG_ROOT}/current" ]; then
  SRC=$(readlink -f "${PROD_ROOT}/current")
  if [ -n "${SRC}" ] && [ -d "${SRC}" ]; then
    cp -a "${SRC}" "${STG_ROOT}/releases/initial-${TS}"
    ln -sfn "${STG_ROOT}/releases/initial-${TS}" "${STG_ROOT}/current"
    sudo systemctl restart tongzhuo-staging
    echo "    ✅ staging 已启动（初始代码 = 当前生产版本，空数据库）"
  fi
fi

# E5. nginx staging 站点（先 HTTP，DNS 生效后再用 certbot 加 HTTPS）
STG_NGINX="/etc/nginx/sites-available/tongzhuo-staging"
if [ ! -f "${STG_NGINX}" ]; then
  sudo tee "${STG_NGINX}" > /dev/null <<EOF
# 同桌的TA 测试环境：staging.deskcupid.com
# 与生产配置同构：静态文件走 nginx，/api 反代到本机 3100 端口的 node 服务
server {
    listen 80;
    server_name staging.deskcupid.com;
    root ${STG_ROOT}/current/dist/public;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        client_max_body_size 50m;
    }

    # 前端路由：非 /api 一律回退到 index.html（SPA）
    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
EOF
  sudo ln -sfn "${STG_NGINX}" /etc/nginx/sites-enabled/tongzhuo-staging
  if sudo nginx -t > /dev/null 2>&1; then
    sudo systemctl reload nginx
    echo "    ✅ nginx 站点 staging.deskcupid.com 已启用（HTTP）"
  else
    sudo rm -f /etc/nginx/sites-enabled/tongzhuo-staging
    echo "    ❌ nginx 配置校验失败，staging 站点未启用，请人工检查 ${STG_NGINX}"
  fi
fi

# ---------- F. 每晚备份脚本路径更新 ----------
echo ""
echo "==> [F] 更新备份脚本里的旧路径"
if [ -f /root/backups/nightly.sh ]; then
  if sudo grep -q "${APP_OLD}/data" /root/backups/nightly.sh 2>/dev/null; then
    sudo cp -a /root/backups/nightly.sh "/root/backups/nightly.sh.bak-${TS}"
    sudo sed -i "s#${APP_OLD}/data#${PROD_DATA}#g" /root/backups/nightly.sh
    echo "    ✅ 备份脚本已改指 ${PROD_DATA}"
  else
    echo "    （备份脚本无需修改）"
  fi
else
  echo "    （未发现 /root/backups/nightly.sh，跳过）"
fi

# ---------- 收尾：权限 + 状态汇总 ----------
echo ""
echo "==> 收尾：统一属主并汇总状态"
sudo chown -R ubuntu:ubuntu "${PROD_ROOT}" "${PROD_DATA}" "${STG_ROOT}" "${STG_DATA}" 2>/dev/null || true
echo ""
echo "=========================================================="
echo " 初始化完成！当前状态："
echo "   生产  : $(readlink -f ${PROD_ROOT}/current 2>/dev/null || echo '未发布')"
echo "   staging: $(readlink -f ${STG_ROOT}/current 2>/dev/null || echo '未发布')"
echo "   生产照片: ${PROD_DATA}/photos（$(find ${PROD_DATA}/photos -type f 2>/dev/null | wc -l) 个文件）"
echo "=========================================================="
echo ""
echo "还需要你人工做的两件事："
echo "  1) DNS 加 A 记录 staging.deskcupid.com → ${SERVER_IP}，生效后运行："
echo "       sudo certbot --nginx -d staging.deskcupid.com"
echo "  2)（推荐）照片迁移到对象存储 COS："
echo "       a. 腾讯云控制台开 COS 桶（私有读写，开启「版本控制」防误删）"
echo "       b. 创建子账号密钥（只给该桶的读写权限）"
echo "       c. 把 COS_BUCKET / COS_REGION / COS_SECRET_ID / COS_SECRET_KEY 追加到 ${ENV_FILE}"
echo "       d. cd ${PROD_ROOT}/current && node dist/migrate-photos.mjs"
echo "       e. 重启服务后确认线上照片正常，再考虑清理本地副本"
echo ""
echo "之后日常发布只需要在自己电脑上跑："
echo "   ./scripts/deploy.sh staging   # 先到测试环境"
echo "   ./scripts/deploy.sh prod      # 测试通过后一键上线（自动校验版本一致性）"
