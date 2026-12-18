# Moving the hub to a new server

Runbook for moving production off AWS EC2 `ulixops@18.218.128.255` onto a new host (agent decision A194).
**Done 2026-12-03 (A195):** production now runs on `ulixops@3.19.16.101`; phase 5 cleanup is still open.
`NEW_IP` below means the new server's address. Every command runs from the laptop unless it says otherwise.

**How it works:** the new server gets the same `~/ulixops.env`, the same running code, logical
Postgres dumps of both databases, and tar copies of the data volumes. The Cloudflare Tunnel token
moves with the env file, so **no DNS change is needed**: whichever server runs `cloudflared` serves
https://ulixops.ulixdigital.com. The old server is only stopped, never wiped, so rollback is one
command until it is decommissioned.

Expected downtime: about 30–40 min, mostly moving the snapshot store (~2.7 GB) through the laptop.
Rehearsal on 2026-12-03 (new host: AWS EC2 m7i-flex.large, Ohio, Elastic IP `3.19.16.101`): both
database restores ~40 s, upload from the laptop ~11 min (snapshot store 525 s, visual store 55 s).
Downloading from the old server took ~15 min on 2026-12-02.

## What moves

| Item                                             | How                     | Notes                                                                |
| ------------------------------------------------ | ----------------------- | -------------------------------------------------------------------- |
| `~/ulixops.env`                                  | file copy               | Holds every hub secret. `INFISICAL_ENCRYPTION_KEY` unlocks the vault |
| Hub database (`pgdata`)                          | `pg_dump` custom format | Sites, users, audit log, approvals, Drive tokens                     |
| Vault database (`infisical-pgdata`)              | `pg_dump` custom format | Site SSH keys and passwords (encrypted)                              |
| `snapshot-store`, `visual-store`, `plugin-store` | tar                     | Rollback snapshots, screenshots, plugin zips                         |
| `redisdata`, `infisical-redisdata`               | tar, with Redis stopped | Queues and sessions                                                  |
| Code (`~/ulixops`)                               | tar from the old server | Exactly the revision that is live, so no surprise migrations         |

Not moved: `scan-work`, `visual-work` (temporary) and `scanner-cache` (ClamAV signatures, re-downloaded
on first start). Raw Postgres data folders are never copied; the dumps are the source of truth.

## Phase 0 — Decide and warn (owner, a few days before)

1. **The runner's outgoing IP changes.** Any client host that only allows SSH/SFTP from
   `18.218.128.255` (host firewall, cPanel/CSF, Wordfence, a managed host like SWCP) must also allow
   `NEW_IP` **before** cutover. Ask each host to allow both until the old server is gone.
2. Pick a quiet window. Avoid the Drive backup window (live setting: Tuesday 18:00 UTC for 8 h; the default is Friday), any scheduled-update window
   (**Settings → Scheduled updates**) and the malware scan window (**Security → Malware scans**).
3. Tell the team the hub is down for about an hour.
4. Make sure the break-glass kit holds `INFISICAL_ENCRYPTION_KEY`, the Drive backup key and the vault
   admin password. If the vault is lost, they are the only way back.

## Phase 1 — Prepare the new server (no downtime)

1. Create the server: Ubuntu 24.04 or 26.04 LTS (26.04 tested in the rehearsal), 2 vCPU, 8 GB RAM, 40 GB+ disk, root access, Docker allowed.
   Firewall: SSH (22) only, from the office/laptop IP. No HTTP/HTTPS ports are needed.
   When the provider asks for an SSH key, give it `~/.ssh/ulixops_deploy_ed25519.pub`.
2. Harden it and install Docker (docs/DEPLOY.md §5). The script copies that key to the `ulixops`
   user, then turns off root and password logins:

   ```bash
   ssh -i ~/.ssh/ulixops_deploy_ed25519 -o IdentitiesOnly=yes root@NEW_IP 'sh -s' < scripts/vps-setup.sh
   ```

   (If the provider's default user is not root, e.g. `ubuntu`, use `ubuntu@NEW_IP 'sudo sh -s'`.
   If the server was launched with an AWS-generated `.pem` key instead, first log in with it and
   append `~/.ssh/ulixops_deploy_ed25519.pub` to `~/.ssh/authorized_keys`. After `vps-setup.sh`
   only the `ulixops` user may log in; it gets both keys, so keep the `.pem` safe as a spare. Remember that a newly
   attached Elastic IP replaces the instance's first public IP.)

3. Set up two shortcuts in the laptop shell you'll use for the rest of this runbook. They reuse one
   SSH connection per server: both servers rate-limit new SSH connections (`ufw limit`, fail2ban),
   and the rehearsal got locked out for several minutes without this.

   ```bash
   KEY=~/.ssh/ulixops_deploy_ed25519
   MUX="-o ControlMaster=auto -o ControlPath=$HOME/.ssh/cm-%r@%h:%p -o ControlPersist=30m"
   OLD="ssh -i $KEY -o IdentitiesOnly=yes $MUX ulixops@18.218.128.255"
   NEW="ssh -i $KEY -o IdentitiesOnly=yes $MUX ulixops@NEW_IP"
   DC='docker compose --env-file ~/ulixops.env -f docker-compose.yml -f docker-compose.prod.yml'
   ```

4. Copy the env file and the live code, then build the images:

   ```bash
   $OLD 'cat ~/ulixops.env' | $NEW 'umask 077; cat > ~/ulixops.env'
   $OLD 'tar -C ~ -czf - ulixops' | $NEW 'tar -C ~ -xzf -'
   $NEW "cd ~/ulixops && cat REVISION && $DC build"
   ```

   **Never start the full stack on the new server before cutover.** With the real env file it would
   join the Cloudflare Tunnel next to the old server and run schedulers against client sites twice.

## Phase 2 — Rehearsal (no downtime)

Run phase 3, steps 4–6, on the new server, using the copy already on the laptop
(`~/ulixops-migration/2026-12-02`), and **skip step 7**. Then check:

```bash
$NEW "cd ~/ulixops && $DC exec -T postgres psql -U ulixops -d ulixops -Atc 'select count(*) from \"Site\"'"
$NEW "cd ~/ulixops && $DC ps"
```

The site count should match production. Note how long each copy took; that's your downtime estimate.
Then put the new server back to "built, nothing running":

```bash
$NEW "cd ~/ulixops && $DC down"
```

## Phase 3 — Cutover (downtime starts at step 2)

1. **Final checks on the old hub:** no deployment, restore, bulk update or approval in progress
   (Activity, Deployments, Backups → Restore).
2. **Stop the old hub's apps** (the databases keep running):

   ```bash
   $OLD "cd ~/ulixops && $DC stop cloudflared web api runner scanner visual"
   ```

3. **Take the final copy** into a new folder on the laptop:

   ```bash
   umask 077; C=~/ulixops-migration/cutover; mkdir -p $C; chmod 700 $C
   $OLD "cd ~/ulixops && $DC exec -T postgres pg_dump -U ulixops -d ulixops --format=custom --no-owner" > $C/hub.dump
   $OLD "cd ~/ulixops && $DC exec -T infisical-db pg_dump -U infisical -d infisical --format=custom --no-owner" > $C/infisical.dump
   $OLD "cd ~/ulixops && $DC stop infisical redis infisical-redis"
   for v in plugin-store snapshot-store visual-store redisdata infisical-redisdata; do
     $OLD "docker run --rm -v ulixops_$v:/v:ro alpine tar -C /v -czf - ." > $C/$v.tgz
   done
   $OLD "cd ~/ulixops && $DC stop"
   ```

   The old server is now fully stopped and unchanged. Rollback is still possible.

4. **Fresh volumes on the new server:**

   ```bash
   $NEW "cd ~/ulixops && $DC down -v && $DC create"
   ```

5. **Restore the databases:**

   ```bash
   $NEW "cd ~/ulixops && $DC up -d --wait postgres infisical-db"
   $NEW "cd ~/ulixops && $DC exec -T postgres psql -U ulixops -d ulixops -c 'CREATE ROLE ulixops_app'"
   $NEW "cd ~/ulixops && $DC exec -T postgres pg_restore -U ulixops -d ulixops --no-owner --exit-on-error" < $C/hub.dump
   $NEW "cd ~/ulixops && $DC exec -T infisical-db pg_restore -U infisical -d infisical --no-owner --exit-on-error" < $C/infisical.dump
   ```

   (Rehearsal: use `~/ulixops-migration/2026-12-02` instead of `$C`.) `ulixops_app` gets its
   password from the migrate service in step 7, and the dump restores its grants. Both restores
   were tested against the 2026-12-02 copy (Postgres 17, `--exit-on-error`, 202 grants restored).

6. **Restore the volumes** (Redis is not running yet, so its files are written cleanly):

   ```bash
   for v in plugin-store snapshot-store visual-store redisdata infisical-redisdata; do
     $NEW "docker run --rm -i -v ulixops_$v:/v alpine tar -C /v -xzf -" < $C/$v.tgz
   done
   $NEW 'docker run --rm -v ulixops_snapshot-store:/s -v ulixops_plugin-store:/p -v ulixops_visual-work:/w -v ulixops_visual-store:/v alpine:3.20 sh -c "chown -R 1000:1000 /s /p /w /v && chmod 750 /s /p /w /v"'
   ```

7. **Start everything on the new server.** This brings up `cloudflared`, so the hub is live again:

   ```bash
   $NEW "cd ~/ulixops && $DC up -d --remove-orphans && sleep 30 && $DC ps"
   ```

   Every service should be `Up`, and `healthy` where it has a health check. `migrate` exits 0.

   If `redis` keeps restarting with "Bad file format reading the append only file" (happened on
   2026-12-03: a zero block in the old AOF), rebuild the AOF from the clean shutdown `dump.rdb`:

   ```bash
   $NEW 'cd ~/ulixops && '"$DC"' stop redis
   docker run --rm -v ulixops_redisdata:/v alpine mv /v/appendonlydir /v/appendonlydir.damaged
   docker run -d --name redis-fix --network none -v ulixops_redisdata:/data redis:8-alpine redis-server --appendonly no
   sleep 5; docker exec redis-fix redis-cli dbsize; docker exec redis-fix redis-cli config set appendonly yes
   sleep 10; docker exec redis-fix redis-cli shutdown save; docker rm -f redis-fix'
   ```

## Phase 4 — Check (owner)

- Cloudflare Zero Trust → Networks → Tunnels: the tunnel is **Healthy** and its connector shows `NEW_IP`.
- https://ulixops.ulixdigital.com: sign in with 2FA (proves the TOTP key moved).
- Dashboard: same site count and last-seen times as before.
- Pick a low-risk site → **Test connection** (proves vault + runner + the new outgoing IP).
- Backups → snapshots list loads. Settings → Google Drive still shows connected.
- Activity: your sign-in and the test are logged.
- Watch `$NEW "cd ~/ulixops && $DC logs -f --since 10m api runner"` for a few minutes.

## Rollback (any time before decommissioning)

```bash
$NEW "cd ~/ulixops && $DC stop"
$OLD "cd ~/ulixops && $DC up -d"
```

Anything done on the new hub after cutover is lost on rollback. **Never run both stacks at once.**

## Phase 5 — After cutover

1. Point all docs and tooling at the new host: `CLAUDE.md`, `docs/DEPLOY.md`, `docs/HANDOVER.md`,
   `docs/BREAK-GLASS.md`, `docs/ROADMAP.md`, `README.md`, deploy script examples, CI `DEPLOY_HOST`.
   Add a decision row.
2. The next normal deploy is `DEPLOY_HOST=ulixops@NEW_IP sh scripts/deploy-direct.sh`. Undeployed
   local work (for example A186) goes out then, not during cutover.
3. Keep the old server **stopped** for 7 days. Then take a final disk snapshot, terminate it,
   release its Elastic IP and ask the client hosts to remove `18.218.128.255`.
4. Delete `~/ulixops-migration` from the laptop once the new hub has passed a full week, including
   a weekly Drive backup.
5. Update the break-glass kit with the new host and provider console login.
