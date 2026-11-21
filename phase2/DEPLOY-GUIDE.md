# NexoraEdge on AWS EC2 — setup + deploy guide

## Architecture

```
browser → Cloudflare CDN (nexoraedge.digital) → cloudflared tunnel → EC2 (Next.js + SQLite)
                                                                     ↓ provisions
                                          AWS ECS Fargate (customer app containers) ← GHCR images
```

- The **platform** (dashboard + deploy system + GitHub App endpoints) runs on one
  EC2 instance with a local SQLite database.
- **Customer apps** run on AWS Fargate (built on GitHub Actions, stored in GHCR).
- No open inbound ports: **cloudflared** connects outbound to Cloudflare.

## One-time EC2 setup

1. **IAM role** `nexoraedge-ec2`: trust `ec2.amazonaws.com`, attach
   `AmazonSSMManagedInstanceCore` + S3 read on the release bucket
   (`nexoraedge-releases`). See `phase2/iam-control-policy.json` for the
   control-plane policy (attached to the `nexoraedge-control` IAM user).
2. **EC2 instance**: `t3.micro` (x86_64 — matches the GitHub Actions build),
   Ubuntu 24.04, the role above, security group allowing **SSH (22) from your IP only**.
3. **Run the bootstrap** on the instance (SSH or SSM Run Command):
   `curl -fsSL <raw-url>/phase2/ec2-bootstrap.sh | bash`
4. **Fill `/opt/nexoraedge/.env`** (the bootstrap creates a template).
5. **cloudflared tunnel**: install cloudflared, `cloudflared tunnel login`,
   `cloudflared tunnel create nexoraedge`, config file mapping
   `nexoraedge.digital` + `www.nexoraedge.digital` → `http://localhost:3000`,
   `cloudflared tunnel route dns -f nexoraedge <tunnel-id>`, then
   `cloudflared service install` (systemd).
6. Set the repo **variable** `DEPLOY_ENABLED=true` (repo → Settings → Secrets and
   variables → Actions → Variables) — this gates the deploy workflow.

## Deploy (every push to main, automatic)

GitHub Actions: build standalone → tar → upload to S3 → SSM runs
`/opt/nexoraedge/deploy.sh <sha> <bucket>` → symlink switch → health check → done.

Manual: Actions → **"Deploy to AWS EC2"** → Run workflow.
