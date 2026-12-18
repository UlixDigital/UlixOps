# Deploying UlixOps to ulixops.ulixdigital.com

The hub runs on its own VPS with Docker. Nobody can reach it directly: the server accepts only SSH, and the website is reached only through a Cloudflare Tunnel, behind a Cloudflare Access (Zero Trust) login and IP allowlist.

```
browser ──▶ Cloudflare Access (login + allowed IPs) ──▶ Cloudflare Tunnel ──▶ VPS: cloudflared ──▶ web
```

**Live host:** AWS EC2 `ulixops@3.19.16.101`. All deploys (`scripts/deploy-direct.sh`, `scripts/deploy.sh`, CI `DEPLOY_HOST`) go there.

### Access cheatsheet (agents / Claude)

| What                  | Value                                             |
| --------------------- | ------------------------------------------------- |
| SSH user@host         | `ulixops@3.19.16.101`                             |
| Deploy key (laptop)   | `~/.ssh/ulixops_deploy_ed25519`                   |
| Public URL            | `https://ulixops.ulixdigital.com`                 |
| App dir on server     | `~/ulixops`                                       |
| Runtime env on server | `~/ulixops.env` (never commit or paste into chat) |

```sh
# Shell on live
ssh -i ~/.ssh/ulixops_deploy_ed25519 -o IdentitiesOnly=yes ulixops@3.19.16.101

# Deploy from laptop (committed code only)
DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy.sh

# Compose on live (after ssh)
cd ~/ulixops
set -a; . ~/ulixops.env; set +a
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

Steps marked **(owner)** need your accounts or payment. Steps marked **(Claude)** can be run by Claude Code once you've done the step before.

## 1. Clear the DNS name for the hub (owner)

`ulixdigital.com` is already on Cloudflare, so no DNS move is needed.

1. Cloudflare dashboard → `ulixdigital.com` → **DNS → Records**.
2. **Delete** any existing record named `ulixops` (for example an `A` record pointing at the server's IP). The hub must not be reached by IP: the server's web ports are closed, and the tunnel creates its own `CNAME` record for `ulixops` in step 3.

## 2. Turn on Cloudflare Zero Trust and protect the hub (owner)

1. Cloudflare dashboard → **Zero Trust**. Choose a team name and the Free plan (up to 50 users).
2. **Access → Applications → Add an application → Self-hosted**:
   - Application domain: `ulixops.ulixdigital.com`
   - Policy "UlixOps team": **Action** Allow. **Include**: the email addresses of the people who may use the hub. **Require**: IP ranges, your office/VPN IP addresses.
   - Session duration: 12 hours (matches the spec's absolute session limit).
3. Save. From now on, nobody reaches the hub without passing this login.

## 3. Create the Cloudflare Tunnel (owner)

1. Zero Trust → **Networks → Tunnels → Create a tunnel** → type **Cloudflared**, name `ulixops`.
2. On the "install connector" screen, copy the **token**: the long string after `--token` in the commands shown. Don't install anything; the hub runs its own connector container.
3. Save the token on **your computer** in this file (git-ignored, never committed):
   `.dev/cloudflare-tunnel-token`. Don't paste it into chat.
4. **Public hostname**: subdomain `ulixops`, domain `ulixdigital.com`, service type `HTTP`, URL `web:3000`.

## 4. Rent the VPS (owner)

Size: **2 vCPU and 4 GB RAM** is comfortable. 2 GB works for now: the setup script adds swap so the image builds fit, but builds are slower. Operating system: **Ubuntu 24.04 LTS** (or newer LTS). All images run on both x86 and ARM.

### On AWS (EC2)

1. **Billing first:** Billing → Budgets → create a monthly budget of e.g. USD 10 with an email alert.
2. **Region:** the one closest to you.
3. **EC2 → Key pairs → Actions → Import key pair:** name `ulixops-deploy`, paste the public key Claude Code gives you (`~/.ssh/ulixops_deploy_ed25519.pub`).
4. **EC2 → Launch instance:**
   - Name `ulixops-hub`
   - AMI: **Ubuntu Server 26.04 LTS (or 24.04), 64-bit (Arm)**. The architecture must match the instance type: Arm for `t4g`, x86 for `t3`
   - Instance type: **`t4g.small`** to start on the free plan (2 GB), or **`t4g.medium`** (4 GB) for day-to-day use
   - Key pair: `ulixops-deploy`
   - Network settings → security group: **only SSH (port 22)**. Do **not** allow HTTP or HTTPS; the tunnel needs no inbound ports.
   - Storage: **30 GB gp3**, with **Encrypted** turned on
   - Advanced details: IAM instance profile with the **`AmazonSSMManagedInstanceCore`** policy (lets you open a shell from the AWS console in an emergency, even if SSH is locked down), and **termination protection** on. Leave metadata version at **IMDSv2 only** (the default).
5. Optional: **Elastic IP** so the address survives a stop/start.
6. Send Claude the instance's **public IPv4 address** (that's not a secret).

## 5. Harden the server (Claude)

```sh
# AWS (log in as "ubuntu" before hardening)
ssh -i ~/.ssh/ulixops_deploy_ed25519 ubuntu@<server-ip> 'sudo sh -s' < scripts/vps-setup.sh
```

This updates the system and installs Docker. It also creates the `ulixops` deploy user, allows only SSH key logins (no passwords, no root, and no more `ubuntu`), opens only the SSH port in the firewall, adds swap on 2 GB servers and turns on automatic security updates. For emergencies, use EC2 → Connect → Session Manager.

## 6. Deploy

### Direct (preferred)

```sh
DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy-direct.sh
```

Syncs the local working tree over SSH/rsync and rebuilds on AWS. No GitHub or `.git` needed (A124). There is no hosted CI; run lint, format check, type-check, tests and `pnpm audit:deps` locally first (A128).

### Legacy git deploy (laptop)

```sh
DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy.sh
```

On the first run this creates `~/ulixops.env` on the server, readable only by the deploy user. It generates the database and Redis passwords there, and copies in the tunnel token from `.dev/cloudflare-tunnel-token`. Every run sends only **committed** code, builds the images on the server, runs the database migration and restarts the stack.

## 7. Create the first Admin (Claude)

```sh
ssh -i ~/.ssh/ulixops_deploy_ed25519 -o IdentitiesOnly=yes ulixops@3.19.16.101 \
  'cd ~/ulixops && docker compose --env-file ~/ulixops.env -f docker-compose.yml -f docker-compose.prod.yml \
   exec api node dist/cli.js create-admin --email you@ulixdigital.com --name "Your Name"'
```

This prints a one-time setup link to `https://ulixops.ulixdigital.com/setup?token=…`, valid for 24 hours. Open it yourself (it's a credential, so don't forward it), set a password and scan the 2FA QR code.

## 8. Check it (owner)

Open `https://ulixops.ulixdigital.com`. You should see the Cloudflare Access login first, then the UlixOps sign-in page. After signing in, the home page shows **API: Healthy**.

## 9. Clean up (owner)

- Delete (or change the password of) the Hostinger FTP account for `app.wphelpertools.com`. Its password was shared in a chat.
- Store the server IP, the deploy key's location and the Cloudflare account owner in the break-glass kit (docs/BREAK-GLASS.md).

## Working locally on a copy of live data (A197)

```sh
sh scripts/pull-live-data.sh   # live hub database -> local database ulixops_live (read-only on live)
sh scripts/dev-live.sh         # API + web on http://localhost:3000, sign in with your live password
```

- Localhost only: API and web listen on 127.0.0.1 (the API refuses `DEV_SKIP_2FA` otherwise), so
  nobody on the office network can reach this 2FA-less copy.
- Copies only the hub database. The vault, `ulixops.env`, Redis and snapshot/screenshot files stay on
  live, so the local hub cannot reach any client site. Schedulers are off and no runner starts.
- No 2FA locally (`DEV_SKIP_2FA=true`, only for users who have 2FA on live). No Cloudflare Access:
  it only sits in front of the live URL. Live keeps both: the API refuses `DEV_SKIP_2FA` outside
  development on localhost, and `ulixops.env` never sets it.
- The dump sits in `~/.ulixops-live` (mode 700): it holds user emails, password hashes and the
  audit log. Re-run `pull-live-data.sh` to refresh; your normal dev database `ulixops` is untouched.
- Ship improvements as usual with `scripts/deploy-direct.sh`.

## Going live with sister companies (Phase 5, A206)

Phase 5 (companies, home page, Stripe billing, fair runner use) is built but **not deployed**. Do these in order, when you decide. Nothing here touches any domain other than `ulixops.ulixdigital.com`.

### A. Before deploying (owner)

1. **Back up the live database first** (the deploy runs 5 new migrations: organizations, roles, settings per company, companies, billing). `sh scripts/pull-live-data.sh` keeps a dump in `~/.ulixops-live` (copy it somewhere safe); `scripts/backup-hub-db.sh` also covers it if it is scheduled on the server (docs/BREAK-GLASS.md).
2. **Runner concurrency.** The new default is 4 parallel jobs (A205). If `~/ulixops.env` sets `RUNNER_CONCURRENCY=2`, change it to 4 (or remove the line). Optional: `RUNNER_JOBS_PER_COMPANY` (default 2).
3. Deploy as usual: `DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy-direct.sh`. The `migrate` container applies the migrations before the API starts. All 40 sites and the existing users become the **Ulix Digital** organization and work as before. Billing stays **off** until step C.

**Check:** sign in, open the dashboard (now at `/dashboard`), a site, Settings and Approvals; Platform → **Companies** is empty.

### B. Stripe account (owner, in Stripe's dashboard)

Do it first in **test mode**, then repeat in live mode.

1. **Products → Add product** "UlixOps", three **monthly, recurring USD** prices: **$39** (1 website), **$290** (10 websites), **$625** (25 websites). Copy the three price ids (`price_…`).
2. **Developers → API keys → Create restricted key** with **Write** on: Customers, Checkout Sessions, Subscriptions, Customer portal (Billing portal). Keep it in the password manager; don't paste it into chat.
3. **Settings → Billing → Customer portal:** allow updating the payment method, viewing invoices and cancelling. **Turn off "switch plans"** (plan changes go through UlixOps so it can refuse a plan smaller than the websites in use).
4. **Developers → Webhooks → Add endpoint** `https://ulixops.ulixdigital.com/api/billing/webhook` with the events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`, `invoice.paid`. Copy its **signing secret** (`whsec_…`).

### C. Turn billing on (owner, then Claude can check)

1. In `~/ulixops.env` on the server add (all four, or billing stays off):
   ```
   STRIPE_WEBHOOK_SECRET=whsec_…
   STRIPE_PRICE_SITE_1=price_…
   STRIPE_PRICE_SITE_10=price_…
   STRIPE_PRICE_SITE_25=price_…
   ```
   then run the deploy again (it restarts the API with them).
2. In UlixOps as a Super Admin: **Settings → Credentials → Stripe secret key → Request to set key**, approve it (self-approved), and paste the restricted key. It is stored only in the vault.
3. **Stripe must be able to reach the webhook.** Today Cloudflare Access blocks everything that isn't a Ulix login, including Stripe. Add, in Zero Trust → Access → Applications, a **second self-hosted application** for `ulixops.ulixdigital.com` with path `api/billing/webhook` and a policy **Action: Bypass, Include: Everyone**. The more specific path wins, so only that one address opens; the API checks Stripe's signature on every request and ignores anything unsigned. Until this is done, payments still succeed at Stripe but UlixOps never hears about them.
4. **Check (test mode):** Platform → Companies → **Invite company** to a test email of your own → open the link → register with 2FA → Settings → Billing → choose 1 website → pay with Stripe's test card `4242 4242 4242 4242` → back on Billing the plan shows **Active, 0 of 1** within a minute. In Stripe → Webhooks the deliveries show **200**.

### D. Letting companies in (owner decision, still open)

Companies' staff need the **whole** app (dashboard, sites, settings), not only the home and sign-in pages. With Cloudflare Access as it is today (Ulix emails from office IPs only), **they cannot use the live hub**. Decided 2026-12-10: keep Access as it is for now. When you're ready, choose one:

- **App login only:** change the main Access application's policy to **Bypass / Everyone** (or remove the application). Everyone then signs in with UlixOps's own password + mandatory 2FA, the login rate limits and lock-outs; **Ulix staff are still held to the office IP allowlist** by the app itself (Settings → IP allowlist, A202). Companies stay fully self-service.
- **Company emails in Access:** keep Access, drop its office-IP requirement (the app keeps enforcing it for Ulix staff), and add each company user's email to the policy. Companies then log in twice, and every new company user needs Ulix to add them first.

Ask Claude to update this section and DECISIONS.md once chosen.

### E. Live mode

Repeat **B** in Stripe's live mode, replace the four values in `~/ulixops.env` and the Stripe key in Credentials (Request to set key again), deploy, and check with a real payment you then refund in Stripe.

## Moving to a new server

See docs/SERVER-MIGRATION.md (A194): rehearsal, cutover, checks and rollback.

## Notes

- The hub's own runtime secrets (database and Redis passwords, session and TOTP keys, the vault's keys, the tunnel token) exist only in `~/ulixops.env` on the server. Site SSH keys live in the vault. To rotate a hub secret, edit that file and run the deploy again (never change `INFISICAL_ENCRYPTION_KEY`: the vault's data is encrypted with it).
- **Vault (Infisical).** The first deploy needs the vault admin's email: `VAULT_ADMIN_EMAIL=you@ulixdigital.com DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy.sh`. It claims the fresh vault, writes the vault admin password to `~/infisical-admin.txt` on the server (mode 600), and gives the runner its own login. Move that password into the password manager and the break-glass kit, then delete the file. To open the vault UI, tunnel to it: `ssh -L 8081:127.0.0.1:8081 -i ~/.ssh/ulixops_deploy_ed25519 -o IdentitiesOnly=yes ulixops@3.19.16.101`, then browse to `http://localhost:8081`. Normally you won't need it: create SSH keys in UlixOps under Settings → Credentials.
- **Malware scans (ClamAV + YARA, A138/A140).** Nothing to set up: no licence or account. On the first start the scanner downloads ClamAV signatures (~110 MB) into the `scanner-cache` volume and refreshes them every 12 h; until then scans run with the YARA webshell rules only and say so. A scan needs up to ~1.5 GB of RAM in the scanner (capped at 2 GB) and up to ~1.5 GB of free disk for the temporary site copy. By default production sites are scanned weekly, one at a time; change the schedule (frequency, UTC time window, staging) and run, queue or stop scans under **Security → Malware scans**.
- **Google Drive backups (A145, A146).** One-time (owner), on **Settings → Google Drive**, which lists the steps: (1) Google Cloud Console as ulixdevs@gmail.com: project with the _Google Drive API_ enabled; Google Auth Platform audience _External_ and **Publish app** (In production; the drive.file scope needs no Google review, and a "Testing" app's sign-in expires after 7 days); OAuth client of type **Web application** with the authorized redirect URI shown on the page (`https://ulixops.ulixdigital.com/oauth/google/callback`); paste its client ID and secret on that page. (2) `openssl rand -hex 32`: save it in the password manager **and** the break-glass kit, then paste it as the backup encryption key. (3) Click **Sign in with Google**, choose ulixdevs@gmail.com, Allow. Default schedule: Fridays from 18:00 UTC.
- **Super Admin (A134 / A172).** First grant is usually on the server (person must already be an Admin with 2FA): `ssh -i ~/.ssh/ulixops_deploy_ed25519 -o IdentitiesOnly=yes ulixops@3.19.16.101 'cd ~/ulixops && set -a && . ~/ulixops.env && set +a && docker compose -f docker-compose.yml -f docker-compose.prod.yml exec api node dist/cli.js grant-super-admin --email you@ulixdigital.com'`. Afterwards, a Super Admin can promote other Admins (with 2FA) under Settings → Users, or use `revoke-super-admin` / demote in the UI. Their risky actions are then self-approved; every other Admin is alerted.
- **Vulnerability feed (Wordfence Intelligence, A132/A133).** One-time (owner): create a free API key at wordfence.com → Account → Integrations. In UlixOps, **Settings → Credentials → Wordfence Intelligence API key → Request to set key**; a second Admin approves on **Approvals**; the requester then pastes the key there within 24 hours. It is sealed to the runner and stored only in the vault (folder `/ssh-keys`, name `WORDFENCE_API_KEY`), and the first feed sync starts straight away; after that it syncs daily. Adding it directly in the vault UI (tunnel above) also works.
- The test WordPress site never runs on the server.
- Docker can bypass the `ufw` firewall for published ports, so the production stack publishes **none** (`docker-compose.prod.yml` removes the web port). Never add `ports:` to production services.

## Backups never live on the hub (A211, A212)

- Quick snapshots go to Google Drive (`UlixOps Backups/Quick snapshots`), encrypted with the backup key. Connect Drive and add the backup key (Backups page / Settings → Credentials) **before** the first update after this deploy: with no Drive, updates, plugin deletes and deploys are refused.
- `SNAPSHOT_ENCRYPTION_KEY` and `SNAPSHOT_STORE_DIR` are no longer used; they can stay in `~/ulixops.env` harmlessly.
- The deploy scripts remove the old `<project>_snapshot-store` Docker volume (old encrypted snapshots; their rows are closed by migration `20261214130000_snapshots_drive_only`). Open restore points from before the deploy can no longer be used.
- Do not run `scripts/backup-hub-db.sh` on the server; it refuses. Hub and vault database backups come from your laptop with `scripts/backup-hub-remote.sh` (streams over SSH, nothing lands on the server; docs/BREAK-GLASS.md).
- The prod overlay puts `edge` on an internal network: only `cloudflared` can reach the internet, `web` cannot (A230). The first deploy after this change recreates `web` and `cloudflared` (a short blip). Containers also have memory caps and rotated logs.
- `visual` and `scanner` run on their own `sidecar-out` network. After the deploy, run `sudo bash scripts/sidecar-firewall.sh install` once on the server (it drops their traffic to private and link-local addresses, including the AWS metadata service, and re-applies on boot; `DRY_RUN=1` shows the rules first), and set the instance metadata hop limit to 1 (command in the script header). Not applied by the deploy itself.
