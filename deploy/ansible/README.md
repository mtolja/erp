# Deploying the ERP with Ansible

One Rocky Linux 9 (or RHEL 9) server runs PostgreSQL, the API, the worker and nginx. Services are native systemd units with SELinux enforcing. There is no Docker and no Redis: the queue is the PostgreSQL outbox.

```
deploy/ansible/
  inventories/{demo,test,production}/   hosts.yml, group_vars/erp/main.yml, vault.yml (encrypted, not committed)
  playbooks/site.yml                    the whole server: base, postgresql, nodejs, erp, nginx, scan
  playbooks/deploy.yml                  a new release on a set-up server
  playbooks/rollback.yml                back to the previous release
  playbooks/scan.yml                    OpenSCAP CIS Level 1 report
  roles/base        hardening: SELinux, firewalld, SSH, sysctl, auditd, journald, AIDE, chrony, security updates
  roles/postgresql  PGDG PostgreSQL 16 on localhost; roles erp_owner and erp_app; WAL archive and nightly base backup
  roles/nodejs      Node.js 22 from AppStream
  roles/erp         release install, migrations, symlink switch, health check, automatic rollback, systemd sandboxing
  roles/nginx       TLS 1.2/1.3, HSTS, CSP, static web app, /api proxy, rate limit on sign-in
  roles/openscap    CIS Level 1 scan; the HTML report goes to deploy/ansible/reports/
```

## What you need

- A control machine with Ansible 2.16 or newer and the collections: `ansible-galaxy collection install -r requirements.yml`.
- The server: Rocky Linux 9 minimal, reachable by SSH with a key. The deploy user must be in `wheel`, because SSH is limited to that group.
- DNS for the server name, and a TLS certificate and key for it.
- A release archive, built in CI or on a build machine (never on the server): `scripts/build-release.sh 1.0.0` writes `dist-release/erp-1.0.0.tar.gz` and its `.sha256`.

## First installation

1. Fill in `inventories/<env>/hosts.yml` (address) and `group_vars/erp/main.yml`:
   - server name
   - `erp_tenant_id`: generate once with `uuidgen` and never change it
   - admin networks for SSH
   - SMTP host
   - `erp_mer_mode` (`demo` until MER issues live credentials)
2. Create the secrets:
   ```
   cp inventories/test/group_vars/erp/vault.yml.example inventories/test/group_vars/erp/vault.yml
   # fill in: database passwords, SECRETS_KEY (openssl rand -base64 32), Entra, MER, SMTP, TLS
   ansible-vault encrypt inventories/test/group_vars/erp/vault.yml
   ```
   Keep the vault password in `~/.erp-vault-pass` (mode 600) or pass `--ask-vault-pass`. Real credentials live only in the encrypted vault and in `/etc/erp/*.env` on the server, never in the repository.
3. Run everything:
   ```
   ansible-playbook -i inventories/test/hosts.yml playbooks/site.yml -e erp_release_archive=../../dist-release/erp-1.0.0.tar.gz
   ```
4. Create the break-glass administrator once. Store the password and the printed TOTP secret in the safe:
   ```
   sudo -u erp bash -c 'set -a; . /etc/erp/erp.env; cd /opt/erp/current/api; ERP_BG_PASSWORD="<16+ chars>" node dist/cli/create-break-glass.js admin@example.hr'
   ```
5. Sign in with Entra ID. Map Entra groups to roles under Settings, and enter the legal entity details, bank accounts and the email sender (each needs an approval).

## Deploying a new release

```
scripts/build-release.sh 1.1.0
cd deploy/ansible
ansible-playbook -i inventories/production/hosts.yml playbooks/deploy.yml -e erp_release_archive=../../dist-release/erp-1.1.0.tar.gz
```

The `erp` role takes these steps:
1. Checks the archive against its `.sha256`.
2. Unpacks it to `/opt/erp/releases/erp-1.1.0`, owned by root and read-only for the service.
3. Runs the migrations as `erp_owner`. Its password is in `/etc/erp/migrate.env`, which only root can read.
4. Points `/opt/erp/current` at the new release and restarts `erp-api` and `erp-worker`.
5. Waits for `GET /health` and checks the worker is running. **If either fails, it puts the previous release back, restarts it and stops with the journal command to run.**
6. Keeps the last 5 releases.

Migrations are forward-only. A release's migrations must keep the previous release working: add columns and tables, and remove them only in a later release. That is what makes the automatic rollback safe.

To run only the migrations: `--tags migrate`. To go back by hand: `playbooks/rollback.yml`, or `-e erp_rollback_to=erp-1.0.0` for a specific release.

## Where things are on the server

| What | Where |
|---|---|
| Releases, current release | `/opt/erp/releases/`, `/opt/erp/current` (symlink) |
| Configuration and secrets | `/etc/erp/erp.env` (root:erp 0640), `/etc/erp/migrate.env` (root 0600) |
| Services | `erp-api` (127.0.0.1:3000, only nginx reaches it), `erp-worker`, `nginx`, `postgresql-16` |
| Logs | `journalctl -u erp-api -u erp-worker` (JSON, one line per event; follow a `correlation_id`), `/var/log/nginx/`, `/var/lib/pgsql/16/data/log/` |
| Backups | `/var/lib/pgsql/backup/{base,wal}`; timer `erp-pg-backup.timer` (02:15 nightly) |
| Scan reports | `/var/log/erp-oscap/`; copied to `deploy/ansible/reports/` |

Each request gets a correlation ID. nginx sets it from `$request_id`, so the same ID appears in the nginx access log (`req_id=`), the API log, audit events, MER calls (`provider_call.correlation_id`), and the error box users see ("Referenca").

## Troubleshooting

- **The API does not start.** Run `journalctl -u erp-api -n 50`. A configuration error says exactly which variable is wrong; production refuses dev login, MER mock, log-only mail, the dev DB password and missing secrets. Fix the inventory or vault and re-run `site.yml --tags app`.
- **502 from nginx.** The API is down, or SELinux blocks the port. Check `systemctl status erp-api` and `ausearch -m avc -ts recent`. The role labels the API port `http_port_t` and the web build `httpd_sys_content_t`.
- **Nothing goes to MER, or emails are not sent.** Run `journalctl -u erp-worker`. Parked jobs are shown in the app under Dostava / MER izlaz.
- **Sign-in floods.** nginx limits `/api/auth/` to 10 requests a minute per address (burst 20).

## Backup and restore

- WAL is archived continuously. `pg_basebackup` runs every night, is verified with `pg_verifybackup`, and is kept for `postgresql_backup_keep_days`.
- **Off-site copy:** set `postgresql_offsite_command` (for example an rsync or S3 sync to EU storage). Until then the script warns on every run, because a backup on the same server does not survive losing the server. Retention for evidence is 11 years. The database holds every issued document, so the off-site store must keep that long.
- **Restore** (test it before go-live and then every quarter):
  1. `systemctl stop erp-api erp-worker postgresql-16`
  2. Move the data directory aside: `mv /var/lib/pgsql/16/data /var/lib/pgsql/16/data.broken`
  3. Unpack the chosen base backup as postgres: `mkdir -m 700 /var/lib/pgsql/16/data && tar -xzf /var/lib/pgsql/backup/base/<stamp>/base.tar.gz -C /var/lib/pgsql/16/data`
  4. Replay WAL: put `restore_command = 'cp /var/lib/pgsql/backup/wal/%f %p'` (and `recovery_target_time = '...'` for a point in time) in `conf.d/recovery.conf`, then `touch /var/lib/pgsql/16/data/recovery.signal`
  5. `restorecon -R /var/lib/pgsql/16/data && systemctl start postgresql-16`, and wait until `SELECT pg_is_in_recovery()` is false.
  6. Remove `conf.d/recovery.conf`, then `systemctl start erp-api erp-worker`. Check the audit chain under Settings → Audit log.

## Hardening summary

- **SELinux** enforcing with targeted policy. The Node services run as an unprivileged `erp` user with no login.
- **systemd sandbox** on both services:
  - `ProtectSystem=strict`, `NoNewPrivileges`, an empty capability set, a `@system-service` syscall filter, IP and Unix sockets only, and private /tmp and devices.
  - Memory and task limits.
  - `MemoryDenyWriteExecute` is not set, because the V8 JIT needs writable code pages.
- **firewalld:** SSH only from `base_ssh_allowed_sources` (the play refuses `0.0.0.0/0`); HTTPS and HTTP from `base_https_allowed_sources`; everything else closed, including Cockpit.
- **SSH:** keys only, no root login, `AllowGroups wheel`, verbose logging.
- **Kernel:** no forwarding or redirects, restricted pointers and dmesg, ptrace scope 1; unused filesystems and protocols are disabled.
- **auditd** rules cover identity, sudo, SSH configuration, `/etc/erp` and root commands. **AIDE** checks file integrity daily. The journal is persistent for 90 days.
- **dnf-automatic** installs security updates. Other updates go through a release.
- **PostgreSQL:** listens on localhost only, uses SCRAM, data checksums, and logs connections and slow queries. The application role owns nothing, so row-level security always applies.
- **nginx:** TLS 1.2 and 1.3 (Mozilla intermediate), HSTS, CSP, `X-Frame-Options DENY`, no server tokens, a 10 MB upload limit.
- **OpenSCAP** CIS Level 1 scan after `site.yml` (or `playbooks/scan.yml`). Review the failed rules: fix them in `roles/base`, or note here why they are accepted.

## Open points

- The distribution is Rocky Linux 9 by assumption (not yet confirmed), and so is the single-server layout. For 99% availability, a standby PostgreSQL and a second application server are the next step.
- Monitoring and alerting (for example Prometheus node exporter or the company's existing tool) still need to be chosen: what to watch, and where alerts go.
- The roles were checked with `ansible-lint` (production profile) and `--syntax-check`, and the templates were rendered locally. They have **not yet been run against a real Rocky 9 server**. The first run on the test server is part of go-live preparation.
