# Deployment

The runbook is `deploy/ansible/README.md`. It covers first installation, deploys with automatic rollback, troubleshooting, backup and restore, and hardening.

- Release archive: `scripts/build-release.sh <version>`. It holds the compiled API and worker with production dependencies only, the web build and the migrations. It has no native modules, so one archive runs on any x86_64 Linux with Node 22.
- Server: Rocky Linux 9, SELinux enforcing, systemd units `erp-api` and `erp-worker`, nginx in front, PostgreSQL 16 on the same host. No Docker, no Redis.
- The API listens on `HOST` (default `127.0.0.1`) and trusts `X-Forwarded-For` only from loopback (nginx). That way `req.ip` in logs and download records is the real client.
