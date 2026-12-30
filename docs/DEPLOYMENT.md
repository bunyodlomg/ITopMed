# Deployment and operations

Status (2026-11-13): the application is production-shaped and every item below exists in the repository, but **no production environment has been provisioned yet**. Hosting provider, domain, secret manager and monitoring are open decisions (see ROADMAP → external dependencies). Data must be hosted in Uzbekistan (personal-data localisation; confirm with counsel).

## 1. Topology
```
Internet ─ TLS reverse proxy / load balancer (sets X-Forwarded-For, HTTPS only, HSTS)
            ├─ Next.js app (npm run build && npm run start) × N   — stateless; any number of instances
            └─ Worker (npm run worker)                  × 1–2   — notification outbox, rate-limit housekeeping
Managed PostgreSQL 16+ (in-country) with point-in-time recovery
SMS provider: not contracted yet (SMS stays off: SMS_TRANSPORT=none)
```
Rate limits live in PostgreSQL (`rate_limit_hit()`), so app instances need no shared cache. Health probe: `GET /api/health` (200 `{"status":"ok"}` / 503) — no versions or details.

## 1b. Single-computer installation on a clinic network (`npm run local`)
For a practice without a hosted server: one Windows/macOS/Linux computer runs the embedded PostgreSQL, the production build (`next start` on 127.0.0.1:3000), the worker and an HTTPS reverse proxy on 0.0.0.0:3443 (`scripts/local.ts`). The proxy overwrites `X-Forwarded-For` with the device address. TLS uses a private CA generated with OpenSSL in `.data/certs` (gitignored; the CA key never leaves the computer); every device trusts `itopmed-local-ca.crt` once. `LOCAL_MODE=1` allows the file mailbox in production when no `SMTP_URL` is set — never set it on an internet-facing deployment. Step-by-step: docs/QOLLANMA.md.

## 2. Database setup (once)
1. Create the four roles and the database: `scripts/sql/create-roles.sql` (passwords from the secret manager; see the header of the file).
2. Apply migrations as the owner: `MIGRATION_DATABASE_URL=… npx prisma migrate deploy`.
3. Seed reference data (plans): `npm run db:seed`.
4. Create the first platform administrator: `npm run admin:create -- --login … --name … --role SUPER_ADMIN` (they enrol TOTP at first sign-in and are asked to create recovery codes). Invite every further ITop Med employee from the console (Platform staff → Invite), not with the CLI.
5. Check: `tests/db-security.test.ts` expectations hold in production too — runtime roles must have `rolsuper = false`, `rolbypassrls = false`.

## 3. Environment (secrets from the secret manager — never in the repo or images)
| Variable | Notes |
|---|---|
| `NODE_ENV=production` | enables `__Host-` cookies, HSTS, refuses simulated transports |
| `APP_URL` | public https origin |
| `DATABASE_URL` | `itopmed_app` |
| `PLATFORM_DATABASE_URL` | `itopmed_platform` |
| `PORTAL_DATABASE_URL` | `itopmed_portal` |
| `MIGRATION_DATABASE_URL` | `itopmed_owner` — only for the migration job and backups, **not** given to the app containers |
| `APP_ENCRYPTION_KEY`, `AUDIT_HMAC_KEY` | 32 bytes base64 each; rotating them needs a re-encryption plan (TOTP secrets) |
| `BACKUP_ENCRYPTION_KEY` | 32 bytes base64; store separately from the backups |
| `SMS_TRANSPORT=none` | `dev-outbox` is refused in production; no real provider yet |
| `RATE_LIMIT_STORE=database` | default |
| `DB_POOL_MAX` | per instance; keep `instances × pools(3) × DB_POOL_MAX` below the database connection limit |

## 4. Release procedure
1. `npm ci` · `npm run lint` · `npm run typecheck` · `npm test` · `npm run i18n:check` · `npm run build` — all must exit 0.
2. Review new migrations for `DROP` of hand-written objects (CLAUDE.md rule 2).
3. Take a backup (below), run `prisma migrate deploy`, then roll out app instances and the worker.
4. Smoke test: `/api/health`, admin sign-in with TOTP, one clinic sign-in.

## 5. Backups and restore (acceptance criterion 17)
* **Primary:** the managed database's automated backups with point-in-time recovery (retention per legal advice; at least 30 days suggested).
* **Secondary, provider-independent:** `npm run backup` (as the owner) writes an encrypted, consistent logical export `backups/itopmed-<time>.itmbk` (AES-256-GCM, gzip; manifest with migrations and row counts). Copy it to separate, access-controlled storage in Uzbekistan. Schedule daily.
* **Restore drill (monthly, and after every major release):** `npm run backup:verify -- <file>` restores into a throw-away PostgreSQL and verifies migrations, every row count, every tenant's audit hash chain and RLS on all tables; exit code 0 = restorable. Record the result.
* **Disaster recovery into a new, empty database:** `npm run backup:verify -- <file> --target-owner-url <owner url> --target-superuser-url <superuser url>` (loading needs a superuser because triggers are paused during the load, as with pg_dump). Then rotate all session-related secrets and force sign-in.
* Limits: the export is built in memory — fine for clinic-sized databases (tens of MB); for very large deployments rely on PITR/pg_dump and extend the tool to streaming.

## 6. Monitoring and incident basics
* Logs are structured JSON on stdout (`logger`, PHI-free) — ship them to the log platform; alert on `level=error`.
* Uptime check on `/api/health`; alert on 503.
* Watch the worker log line `worker.pass` (sent / failed / skipped notifications).
* Platform console → Audit → "Verify integrity" checks the audit hash chains on demand.
* Incident response outline: docs/SECURITY-AND-PRIVACY.md.

## 7. Linux server next to other projects (systemd + Nginx)

Used for `itopmed.itoppos.uz` and `admin.itoppos.uz`: since 2026-12-20 on the OVH server 54.37.75.27 (Ubuntu 24.04, only ITop Med; sign in as `ubuntu`, then `sudo`). The previous server 45.138.158.60 only forwards visitors until DNS has moved.

1. On a Windows dev machine: `npm run package:linux` → `dist/itopmed-linux.tar.gz` (built here, so the server never runs a memory-hungry build).
2. Copy it and the installer: `scp dist/itopmed-linux.tar.gz scripts/deploy/server-install.sh scripts/deploy/itopmed-admin.sh root@SERVER:/root/`
3. On the server: `bash /root/server-install.sh /root/itopmed-linux.tar.gz DOMAIN` — the same command updates later.

What it creates (and nothing else): user `itopmed`; `/opt/itopmed` (own Node.js, releases, `current` symlink, last 3 kept); `/var/lib/itopmed/pg` (own PostgreSQL, `127.0.0.1:54329`); `/etc/itopmed/itopmed.env` (secrets, 0640 root:itopmed — back it up, without it backups cannot be decrypted); `/var/backups/itopmed` (daily 03:30, 14 kept); units `itopmed-db`, `itopmed-app` (`127.0.0.1:3100`, MemoryMax 1.2 G), `itopmed-worker`, `itopmed-backup.timer`; one Nginx site file for the domain (tested with `nginx -t`, then only reloaded) and a certbot certificate for that domain only. Nginx overwrites `X-Forwarded-For` with `$remote_addr` (the app trusts the first address).

- Every update takes an encrypted backup with the running release (`itopmed-backup.service`) before migrating; if that backup fails, nothing is changed and the update stops.
- First SuperAdmin: `sudo /opt/itopmed/bin/itopmed-admin LOGIN "Full Name"` (asks for the password).
- There is no email and no self-service reset: a forgotten password is replaced by the clinic's Administrator (Staff page). Clinic bots (`TELEGRAM_TRANSPORT=api`) serve patients only.
- Updates without a pause: Nginx sends requests to the upstream `itopmed_app` (`/etc/nginx/sites-available/itopmed-upstream`): the app on 3100 and, while it restarts, `itopmed-standby` (the new release on the first free port of 3101–3109, started and checked before the swap, stopped afterwards). A release that does not start leaves the running one live. Files of earlier releases (14 days) stay served for screens left open, and form ids are the same in every build (`next.config.ts`). CI rehearses the update under load first (`scripts/deploy/rehearse-update.sh`): one failed request stops the deploy.
- Status/logs: `systemctl status itopmed-app` · `journalctl -u itopmed-app -n 100`.
- Rollback: point `/opt/itopmed/current` at the previous folder in `/opt/itopmed/releases` and restart the three services (migrations are additive; restore a backup if a migration must be undone).

### Speed and "no connection" reports
- The installer adds HTTP/2, 10-minute keep-alive and unbuffered responses to our own Nginx site files (`tune_site`, marked `# itopmed-speed`).
- Texts of client components are one cached file per language (`src/i18n/messages-provider.tsx`), not part of every page: a page is ~25 KB instead of ~107 KB compressed. Never pass `messages` from the server to a provider again.
- `npm run speed` (after `npm run build`) shows what a clinic waits for on a poor line and fails over a limit; run it before a release that touches pages, navigation, `public/sw.js` or the clinic frame. The rules are in ARCHITECTURE.md, "Speed on a slow line".
- Optional, by hand, because it changes the **whole server** and not only ITop Med: BBR keeps the speed on lines that lose packets. `echo tcp_bbr | sudo tee /etc/modules-load.d/bbr.conf; sudo modprobe tcp_bbr; printf 'net.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\nnet.ipv4.tcp_slow_start_after_idle=0\n' | sudo tee /etc/sysctl.d/90-bbr.conf; sudo sysctl --system`. Undo: delete both files and restart the server. Not measured on our server yet.
- "No connection to the server" is shown only after the server missed two answers in a row; a slow answer says "slow". Check with `npm run e2e:slow` and `npm run e2e:offline`.
- If clinics cannot open the site while `curl --resolve itopmed.itoppos.uz:443:54.37.75.27 https://itopmed.itoppos.uz/api/health` answers, the domain's name servers are the cause (2026-12-29: ns1-ns4.eskiz.uz, two addresses in all, did not answer): the fix is at the DNS provider, not in the app.

### SuperAdmin console on its own address (admin.itoppos.uz)
1. DNS: an `A` record `admin.itoppos.uz` → the server's address.
2. Add `ADMIN_URL=https://admin.itoppos.uz` to `/etc/itopmed/itopmed.env`.
3. Deploy (push to `main`, or run the installer): it adds the console's Nginx site and certificate (a missing DNS record only postpones the certificate) and restarts the app. From then on `/admin` is served only there and the clinic address redirects `/admin` to it. Only SUPER_ADMIN accounts can use the console.

### ITop Med billing of clinics
The worker issues each ACTIVE clinic with an ACTIVE subscription one invoice per calendar month from its plan price (hourly, idempotent; due `dueDays` after the day of issue) and suspends clinics whose oldest unpaid invoice is more than `suspendAfterDays` past due (if automatic suspension is on). Activating a trial clinic makes its subscription ACTIVE. Clinics whose trial is over are listed on the console's start page and stopped only if `stopExpiredTrials` is on (default off). Plan prices, limits and trial length are set on `/admin/billing`; limits are enforced when a clinic adds staff or branches. Payments are recorded by the SuperAdmin on the clinic page. Reactivating a suspended clinic is always a person's decision and gives it 7 days before automatic suspension may stop it again (`Subscription.graceUntil`).

### Automatic deploy from GitHub (`.github/workflows/deploy.yml`)
Every push to `main` (or "Run workflow" in the Actions tab): lint, typecheck, i18n, tests → `npm run package:linux` on GitHub's runner → the release is piped over SSH to the server. The deploy key's public half sits in root's `authorized_keys` with `command="/opt/itopmed/bin/itopmed-deploy"` (no shell, no forwarding): it can only hand over a release, which is size- and SHA-256-checked before the bundled installer runs. Repository secret needed: `DEPLOY_SSH_KEY` (private half). The installer puts `itopmed-deploy` in `/opt/itopmed/bin` (releases from 2026-11-20 on); on an older installation copy `scripts/deploy/itopmed-deploy.sh` there once by hand. Without it the workflow still checks and builds, and skips the deploy with a warning. The server's host key is pinned in the workflow.

**One-line update from any device:** `ssh ubuntu@54.37.75.27 sudo itopmed-update` (add `--force` to reinstall the same release). After its checks the workflow also publishes the built release to the GitHub release `main-latest` (assets `itopmed-linux.tar.gz` + `.sha256`; no settings or secrets inside — `stripPrivate` refuses to package any `.env`). `itopmed-update` (`scripts/deploy/itopmed-update.sh`, put in `/usr/local/bin` by the installer) downloads it, checks the SHA-256, skips if the server already runs that commit, and installs it through `itopmed-deploy` (same lock, backup before migrating). The server still never builds. From a Windows PC without pushing, `npm run deploy:vps` builds locally and installs over SSH instead.

## 8. Clinic Windows app: automatic updates

Every push to `main` that passes the checks and deploys (job `deploy`) is also built for Windows by the job `windows`
(`npm run package:win` on GitHub's Windows runner) and published to the release `main-latest` as `ITopMed-Windows.zip`
and the manifest `itopmed-windows.json` (build = commit time + commit, size, SHA-256, PostgreSQL major, Node version).
The zip carries no settings or secrets.

Each installed app (`scripts/lib/auto-update.ts`, run by `scripts/local.ts`):
1. reads the manifest 3 minutes after start, then every 6 hours;
2. downloads a newer build into `%LOCALAPPDATA%\ITopMed\updates`, checks size and SHA-256, unpacks it into
   `%LOCALAPPDATA%\ITopMed\versions\<build>` (nothing running is touched);
3. installs it at night (20:00–07:00) after 20 minutes without saves or page openings — background refreshes
   (queue screens, TV) do not count — or at the next start of the app; the new "ITop Med.exe" waits for the old
   server to stop, and the usual start takes an encrypted backup before any database migration;
4. if the new version fails to start or does not answer within 6 minutes, it marks itself `.bad` and the previous
   version starts again (it is never tried again; the next build is).

"ITop Med.exe" in any folder (desktop shortcut, the folder the clinic unpacked) opens the newest good version.
The server always runs on `%LOCALAPPDATA%\ITopMed\runtime\node.exe`, one fixed path, so the Windows Firewall rule
for the clinic network keeps working after updates (if the rule names another path, the app asks once, when a
person opens it). The running version and one previous are kept; older ones are removed.
A build with another PostgreSQL major version is never installed automatically (its data folder would not open).
Turn off on one computer: `ITM_AUTO_UPDATE=0` in `%LOCALAPPDATA%\ITopMed\.env`; another source: `ITM_UPDATE_URL`.
Packages built before 2026-12-07 have no updater: install the new zip once by hand; from then on it updates itself.
Trust: the download is checked against the manifest from the same GitHub release over HTTPS (no code signing yet).
