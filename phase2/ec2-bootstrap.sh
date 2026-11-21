#!/bin/bash
# NexoraEdge — ONE-TIME EC2 bootstrap. Run ONCE on the instance as root:
#   curl -fsSL <raw-url>/phase2/ec2-bootstrap.sh | bash
# (or via AWS SSM Run Command). Afterwards fill /opt/nexoraedge/.env and
# start the cloudflared tunnel (see phase2/DEPLOY-GUIDE.md).
set -euo pipefail

echo "== NexoraEdge EC2 bootstrap =="

# 1. Node.js 20 (ARM or x64 — matches the instance arch automatically)
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
node -v

# 2. Platform directories + service user
useradd --system --home /opt/nexoraedge --shell /usr/sbin/nologin nexora 2>/dev/null || true
mkdir -p /opt/nexoraedge/releases /opt/nexoraedge/data /opt/nexoraedge/current

# 3. .env template (FILL THE VALUES AFTER THIS SCRIPT)
if [ ! -f /opt/nexoraedge/.env ]; then
  cat > /opt/nexoraedge/.env <<'ENV'
NODE_ENV=production
PORT=3000
DATABASE_URL=file:/opt/nexoraedge/data/nexora.db
AUTH_SECRET=change-me-to-a-long-random-string
RESEND_API_KEY=
RESEND_FROM_EMAIL=NexoraEdge <noreply@nexoraedge.digital>
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_REGION=us-east-1
NEXORA_ECS_CLUSTER=
NEXORA_AWS_GATEWAY=
NEXORA_ALB_LISTENER_ARN=
NEXORA_TASK_SECURITY_GROUP=
NEXORA_TASK_VPC_ID=
NEXORA_TASK_SUBNETS=
NEXORA_EXECUTION_ROLE_ARN=
NEXORA_TASK_ROLE_ARN=
NEXORA_API_URL=https://nexoraedge.digital
ENV
  chmod 600 /opt/nexoraedge/.env
  echo "!! .env created with placeholders — fill it now (see phase2/DEPLOY-GUIDE.md)"
fi

# 4. systemd service
cat > /etc/systemd/system/nexoraedge.service <<'UNIT'
[Unit]
Description=NexoraEdge platform (Next.js standalone)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=nexora
Group=nexora
WorkingDirectory=/opt/nexoraedge/current
EnvironmentFile=/opt/nexoraedge/.env
Environment=NODE_ENV=production
Environment=PORT=3000
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=/opt/nexoraedge

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable nexoraedge

# 5. deploy script (run by GitHub Actions via SSM on every release)
cat > /opt/nexoraedge/deploy.sh <<'DEPLOY'
#!/bin/bash
set -euo pipefail
SHA="$1"; BUCKET="$2"
cd /opt/nexoraedge
echo "deploy $SHA from s3://$BUCKET"
aws s3 cp "s3://$BUCKET/releases/$SHA.tar.gz" "/tmp/release-$SHA.tar.gz"
mkdir -p "releases/$SHA"
tar -xzf "/tmp/release-$SHA.tar.gz" -C "releases/$SHA"
rm -f "/tmp/release-$SHA.tar.gz"
chown -R nexora:nexora "releases/$SHA"
ln -sfn "/opt/nexoraedge/releases/$SHA" /opt/nexoraedge/current
# first boot: base tables (idempotent)
sqlite3 data/nexora.db < current/scripts/base-tables.sql 2>/dev/null || \
  node -e "const db=require('better-sqlite3')('data/nexora.db');db.exec(require('fs').readFileSync('current/scripts/base-tables.sql','utf8'));console.log('base tables ok')"
systemctl restart nexoraedge
sleep 4
curl -sf http://localhost:3000/api/health > /dev/null || { echo "HEALTH CHECK FAILED"; systemctl status nexoraedge --no-pager -l | tail -30; exit 1; }
echo "DEPLOY-OK $SHA"
ls -1dt releases/* | tail -n +6 | xargs -r rm -rf
DEPLOY
chmod 755 /opt/nexoraedge/deploy.sh

# 6. sqlite3 CLI (used by deploy.sh for base tables)
apt-get install -y sqlite3

echo "== bootstrap complete =="
echo "Next: fill /opt/nexoraedge/.env, set up the cloudflared tunnel,"
echo "then trigger the GitHub Actions deploy."
