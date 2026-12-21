# Self-hosting onetime

Run your own copy of onetime on a Linux host or VM. It is one Node process with one SQLite file, behind a reverse proxy that provides HTTPS. The code is the same as on the public site.

Marks used on this page:

- **(tested)**: the project ran this command or setup on Linux (Docker 26, Node 22 on the host, Node 24 or 26 in the image). See [What was tested](#what-was-tested).
- **(not tested)**: the project did not run it. It should work, but check it yourself.

> **Warning: run one instance only.**
>
> The database is one SQLite file, and only one process may write to it.
>
> - Do not run replicas, and never scale the service above 1.
> - Do not put the database on a network filesystem (NFS, EFS, SMB, Azure Files). SQLite locking is not reliable there.
> - When you update, stop the old container or process before you start the new one.
>
> The server locks the database at start. A second server on the same local disk refuses to start (exit code 3). The server cannot detect every network-share setup, so keeping this rule is up to you.

## Contents

1. [Before you start](#before-you-start)
2. [Quick start with Docker Compose](#quick-start-with-docker-compose)
3. [Docker without Compose](#docker-without-compose)
4. [systemd, without Docker](#systemd-without-docker)
5. [Reverse proxy and HTTPS](#reverse-proxy-and-https)
6. [Cloud VMs](#cloud-vms)
7. [Backups](#backups)
8. [Updating](#updating)
9. [Command-line client](#command-line-client)
10. [Files](#files)
11. [Short links](#short-links)
12. [Abuse reports](#abuse-reports)
13. [Settings reference](#settings-reference)
14. [Troubleshooting](#troubleshooting)
15. [What was tested](#what-was-tested)

## Before you start

You need:

- **Docker** (with Compose for the quick start), **or Node.js 22.13 or newer** for running without Docker (installing dependencies and building from source needs 22.19 or newer). Node 24 or newer is recommended. The Docker image uses Node 26.
  - On Node 22 the server prints `ExperimentalWarning: SQLite is an experimental feature` at start. It is harmless. Node 24 does not print it.
- **HTTPS.** Browsers only allow the page's encryption (`crypto.subtle`) in a secure context. Over plain http the page works only on `localhost`. For any other address, put a reverse proxy with a certificate in front.
- **A domain name** that points to your host, so the proxy can get a public certificate.

The public address (origin) is fixed when you build. That is why there is no ready-made image: you always build your own. Set it with `ONETIME_ORIGIN`, for example `https://onetime.example`. Use the exact origin people will type: no path, no trailing slash.

If you offer the service to other people, also set `ONETIME_OPERATOR_NAME` and `ONETIME_OPERATOR_CONTACT`, so the privacy page and the terms page (`/terms`) name you. All build settings are in [Settings reference](#settings-reference).

The self-host build contains no analytics and no Google code.

## Quick start with Docker Compose

`compose.yaml` builds the image and starts one service with a read-only root filesystem, no Linux capabilities, `no-new-privileges`, a restart policy, a named volume for the database, and the port bound to `127.0.0.1` only.

**1. Try it on your own machine.** Plain http is fine on `localhost` **(tested)**:

```sh
ONETIME_ORIGIN=http://localhost:8080 docker compose up -d --build
```

Open http://localhost:8080, create a secret and open the link.

**2. Run it for real.** Build with your public https origin **(tested)**:

```sh
ONETIME_ORIGIN=https://onetime.example docker compose up -d --build
```

Then set up the [reverse proxy](#reverse-proxy-and-https). Until the proxy runs, the site is not reachable from outside, which is intended.

Notes:

- Without `ONETIME_ORIGIN`, Compose refuses to build and prints why **(tested)**.
- Never raise `scale`.
- When Compose recreates the service, it stops the old container before it starts the new one **(not tested)**.
- Compose adds a project prefix to names: the container is called something like `onetime-onetime-1` and the volume `onetime_onetime-data` (the prefix is the folder name by default). `docker compose ps` and `docker volume ls` show the real names. The Compose backup command below looks the volume name up itself.

## Docker without Compose

Build and run **(tested)**:

```sh
docker build --build-arg ONETIME_ORIGIN=https://onetime.example -t onetime .

docker run -d --name onetime --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v onetime-data:/data -p 127.0.0.1:8080:8080 onetime
```

What you get:

- The container runs as uid 1000 (user `node`). The database file in the volume has mode 0600.
- The health check calls `/healthz`. The container shows as healthy after the first 30-second check.
- `docker stop onetime` shuts down cleanly (about half a second in the test).
- `docker logs onetime` holds one start-up line and no request lines.

Keep `-p 127.0.0.1:8080:8080`. Do not publish port 8080 on all interfaces: the app speaks plain http, and the proxy provides TLS and request limits.

A bind mount (a host folder) instead of the named volume must belong to uid 1000: `chown 1000:1000 <dir>` **(not tested)**.

## systemd, without Docker

Use this if you run Node directly on the host. The unit `deploy/onetime.service` expects this layout:

```
/opt/onetime/dist-server/server.mjs
/opt/onetime/dist-selfhost/
/opt/onetime/migrations/
```

Build on a Linux machine with Node 22.19+ and glibc (Debian, Ubuntu, Fedora and similar), then copy the three folders and install the unit. `pnpm install` fetches the `workerd` binary used by the test tooling, and that binary needs glibc. On an Alpine (musl) host, build with Docker instead (see [Docker without Compose](#docker-without-compose)), or build on a glibc machine and copy the three folders: running the server needs only Node 22.13+ **(not tested on an Alpine host)**.

```sh
pnpm install --frozen-lockfile
ONETIME_ORIGIN=https://onetime.example pnpm build:selfhost
sudo mkdir -p /opt/onetime
sudo cp -r dist-server dist-selfhost migrations /opt/onetime/
sudo chmod -R a+rX /opt/onetime
sudo cp deploy/onetime.service /etc/systemd/system/onetime.service
sudo systemctl daemon-reload
sudo systemctl enable --now onetime
```

What was tested here: the build, and running `node dist-server/server.mjs` from a copy of this layout **(tested)**. Copying to `/opt`, `systemctl` and starting the unit under systemd **(not tested)**. Getting pnpm on a bare host (the project pins the version in `package.json`; `corepack enable` provides it) **(not tested)**; it was only run inside the Docker build.

The `chmod` is needed because the unit runs as a dynamic user that owns nothing in `/opt/onetime`. If your build ran with a strict umask (`077`), the copied files are readable by their owner only, and the service could not read its own code. `chmod -R a+rX` makes files readable and keeps execute bits only where they already were. Run on a copy made under `umask 077`: before the command, folders and files are `drwx------` and `-rw-------`; after it `drwxr-xr-x` and `-rw-r--r--` **(tested in a temporary folder; with a real dynamic user not tested)**.

About the unit:

- It runs as a dynamic user, keeps the database in `/var/lib/onetime`, and listens on `127.0.0.1:8080`.
- It expects `node` at `/usr/bin/node`. If yours is elsewhere, edit `ExecStart`.
- It does not restart on exit code 2 (bad settings) or 3 (database locked), so a broken setup does not loop.
- It has strict sandbox settings. `systemd-analyze verify` passes and `systemd-analyze security` rates it 1.3 OK **(tested)**. It does not set `MemoryDenyWriteExecute`, because Node's JIT compiler needs writable and executable memory.

## Reverse proxy and HTTPS

The proxy must:

- terminate TLS (HTTPS) and forward to `127.0.0.1:8080`;
- **keep no access log**, because request paths contain secret ids;
- limit request bodies to the blob size of your largest file, plus a little slack. The default `ONETIME_MAX_FILE_BYTES` (262,144) gives blobs of at most 262,562 bytes, so 300 KiB with headroom (`client_max_body_size 300k` in nginx, `max_size 300KiB` in Caddy; the examples and the Ansible, Helm and Terraform code use the blob plus 3 %, rounded up to the next 100 KiB); a proxy limit below the blob size refuses the largest allowed file, and a secret text is at most 16 KB. The blob size is the file's size class plus 30 bytes, so it jumps at class boundaries:

  | `ONETIME_MAX_FILE_BYTES` up to | Largest body (bytes) |
  |---|---|
  | 16,000 | 16,418 |
  | 65,000 | 65,954 |
  | 131,000 | 131,490 |
  | 262,144 (default) | 262,562 |
  | 524,000 | 524,706 |
  | 1,048,576 | 1,048,994 |
  | 2,097,152 | 2,097,570 |
  | 4,194,304 | 4,194,722 |
  | 5,242,880 (ceiling) | 5,243,298 |

  (Exact boundaries: the file plus up to 388 bytes of name and type must fit the class, so a file just below a round number may take the next class; the app answers 413 above its own limit either way, and `GET /api/limits` shows the setting.) With the ceiling, use 5.3 MB (`client_max_body_size 5300k`). The app allows an upload 60 seconds plus one second per 32 KiB of blob above a text blob (68 s at the default, 220 s at 5 MiB), so give the proxy a body timeout of at least 30 seconds between reads (nginx `client_body_timeout 30s`; Caddy needs none) and read/send timeouts towards the app of at least the app's timeout plus a little (nginx `proxy_read_timeout`/`proxy_send_timeout`: 80 s at the default, 230 s at 5 MiB; the deploy code derives them, see [deploy-architecture.md](deploy-architecture.md#5-tls-and-request-size)).
- Files can be at most `ONETIME_MAX_FILE_BYTES` on a self-hosted server (default 256 KiB, ceiling 5 MiB; the hosted service uses 256 KiB). The page and the CLI ask the server for its limit (`GET /api/limits`) and refuse a larger file before uploading, so a client never sends what the server would refuse. Readers (page and CLI) open files up to 5 MiB from any server.

- pass `PUT` requests to `/api/secrets/<id>` through, as well as `GET` and `POST`. Short links are stored with `PUT`; a proxy or firewall that allows only `GET` and `POST` breaks them (the page then reports an error and nothing is stored). The Caddy and nginx examples have no method filter.

The app never reads `Host` or `X-Forwarded-*` headers, so the proxy needs no forwarding setup.

### Caddy

Use `deploy/Caddyfile.example`. Replace the host name.

- Caddy gets and renews the certificate itself when the domain points to the host and ports 80 and 443 are open. With a public CA certificate **(not tested)**.
- The example has no `log` directive. Do not add one: Caddy writes access logs only when `log` is present.
- Access logs are not the only risk. Without a `log` directive Caddy still writes handler errors with the full request URI and the client IP, for example when the app is restarting and a reveal request arrives. The example therefore starts with a global block, `log default { exclude http.log.error http.stdlib }`, that drops those errors and the TLS handshake errors (client IPs). Keep it. Without the block, a reveal sent while the app was stopped put `/api/secrets/<id>/reveal` into the journal; with it, nothing **(tested with Debian's Caddy 2.6.2, see [deploy-ansible.md](deploy-ansible.md))**.
- Tested with Caddy's local CA (`tls internal`) in a container: page, security headers, the full create and reveal round trip, a 70 KB body refused with 413 (with the old 64 KB limit; the examples now allow 300 KiB), and no request line in Caddy's log **(tested)**. With the Ansible role's rendered Caddy file at the 5 MiB ceiling, a 5,243,298-byte body sent at 30 KB/s (170 s) was stored and revealed intact; Caddy has no timeout of its own that cut it off **(tested, plain HTTP in a container)**.

### nginx

Use `deploy/nginx.conf.example` as `/etc/nginx/conf.d/onetime.conf`. Replace the host name and certificate paths.

- It sets `access_log off`, `error_log ... crit` (lower levels write the request line, with the id), `client_max_body_size 300k` (for the default file limit; the comment lists the values for 1 MiB, 5 MiB and files off), `client_body_timeout 30s`, `proxy_read_timeout`/`proxy_send_timeout 80s`, and sends no forwarding headers.
- Also set the global `error_log` in `nginx.conf` to `crit`.
- **Remove the default site.** Other server blocks, such as the distribution's default site or the nginx image's `conf.d/default.conf`, keep their own access log and catch requests with an unknown host name. In the project's test, `default.conf` logged one request line with a client IP until it was removed.
- Tested with a self-signed certificate in a container: same checks as Caddy **(tested)**.
- Getting the certificate with certbot or acme.sh **(not tested)**.

### HSTS

The site sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` (set in `public/_headers`). `includeSubDomains` makes browsers use HTTPS for every subdomain of the host that serves onetime. If you serve onetime from an apex domain (for example `example.com`) and some subdomains still use plain http, edit that line before you build.

### Optional rate limiting

The app has no per-IP limit, because it keeps no IPs. Only the cap on stored secrets (20,000 by default) stops someone from filling it; when full, creating a secret answers 503.

You can add rate limiting in the proxy (nginx `limit_req`, or a Caddy rate-limit plugin; both examples contain commented hints) **(not tested)**. The proxy then keeps client IPs in memory. That is a trade-off against "no IPs are kept", so say so on your privacy page if you do it.

Without a rate limit, the table of used short-link ids (below) also grows with however many short links someone creates and opens; each row is a few dozen bytes and goes away 7 days after its secret's expiry time.

## Cloud VMs

A cloud VM with a local block disk works like any Linux host. Follow the Docker or systemd steps above.

- **AWS EC2 or a Lightsail instance** (a VM, not the Lightsail container service): keep the data on the instance disk or EBS. **Not tested by the project.**
- **Azure VM** with a managed disk. **Not tested by the project.**

In the firewall or security group, open only ports 80 and 443 to the world. Keep 8080 closed.

ARM (arm64) VMs: the base images support arm64, but the project built and ran only on amd64 **(not tested)**.

### Managed container platforms: not supported yet

Lightsail container service, ECS Fargate, Azure Container Apps and Azure App Service are not supported, because none of them gives this SQLite setup a safe local disk:

- SQLite documents that its WAL mode does not work over a network filesystem. ECS Fargate keeps data only on EFS (NFS), and Azure Container Apps only on Azure Files (SMB or NFS).
- App Service keeps serving from the old container while the new one starts, so two writers can overlap on shared storage.
- The Lightsail container service documents no persistent volumes, so every redeploy would empty the database.

These platforms need a different database (such as Postgres). That is not built.

### Deploy code: Ansible, Helm, Terraform

The repository also has deployment code for the same single-instance setup. Start with [deploy-architecture.md](deploy-architecture.md) (rules and platform support matrix), then:

- [deploy-ansible.md](deploy-ansible.md): `deploy/ansible/`, one Linux host in Docker or systemd mode, with Caddy or nginx.
- [deploy-helm.md](deploy-helm.md): `deploy/helm/`, a one-replica Kubernetes chart with Ingress, and values for on-prem, AKS, EKS and GKE.
- [deploy-terraform.md](deploy-terraform.md): `deploy/terraform/`, one VM on AWS, Azure or Google Cloud, and the Helm release on an existing cluster.

All three have the file limit as a variable (Helm `config.maxFileBytes`/`config.maxFileTtl`, Ansible `onetime_max_file_bytes`/`onetime_max_file_ttl`, Terraform `max_file_bytes`/`max_file_ttl`; defaults 262144 and 3600) and derive the proxy or ingress body limit and timeouts from it. `compose.yaml` takes `ONETIME_MAX_FILE_BYTES` and `ONETIME_MAX_FILE_TTL` from the shell, `deploy/onetime.service` sets them with `Environment=`.

Each guide says what the project tested and what it did not.

## Backups

You do not need backups. A lost database only loses links that nobody has opened yet.

A backup has a cost: it keeps encrypted blobs for as long as you keep the backup, including secrets already revealed or expired. The keys and the plaintext are never in the database, so a backup cannot be read without the links. But it does extend how long encrypted data exists. Keep backups short-lived and protected, or skip them, and say on your privacy page what you do.

This also applies to secrets that were already revealed ("burnt"): the row is deleted with `secure_delete` in the live database, but every backup or disk snapshot taken while it was stored still holds its encrypted blob. How long that lasts depends only on your retention: a burnt blob exists until the last backup or snapshot that contains it is deleted. Anyone who has such a backup and the full old link can recover the secret.

If you back up, **stop the server first.** While it runs it holds the database locked and recent changes can sit in the WAL file next to it, so copying the files is not safe.

Plain Docker volume **(tested)**:

```sh
docker stop onetime
docker run --rm -v onetime-data:/data:ro -v "$PWD":/backup node:26-alpine \
  sh -c 'umask 077 && tar -czf /backup/onetime-data.tgz -C /data . && chown "$0:$1" /backup/onetime-data.tgz' "$(id -u)" "$(id -g)"
docker start onetime
```

Compose. Compose prefixes the volume name with the project name (`<project>_onetime-data`), so ask Docker for the real name instead of guessing it **(tested with a test project)**:

```sh
docker compose stop
VOLUME=$(docker inspect -f '{{range .Mounts}}{{.Name}}{{end}}' "$(docker compose ps -aq onetime)")
docker run --rm -v "$VOLUME":/data:ro -v "$PWD":/backup node:26-alpine \
  sh -c 'umask 077 && tar -czf /backup/onetime-data.tgz -C /data . && chown "$0:$1" /backup/onetime-data.tgz' "$(id -u)" "$(id -g)"
docker compose start
```

The archive `onetime-data.tgz` in the current folder holds the database, and it belongs to you with mode 0600. Without the `umask` and `chown` the helper container (which runs as root) would write a root-owned archive that anyone can read. `docker run --user "$(id -u):$(id -g)"` does not work as a replacement: the data folder belongs to uid 1000 and has mode 0700, so any other user gets "Permission denied" and an empty archive **(tested)**. Restoring a backup **(not tested)**.

## Updating

1. Get the new source.
2. Build again with the same `ONETIME_ORIGIN` (and operator settings).
3. Stop the old container or process.
4. Start the new one on the same data (the same volume, or `/var/lib/onetime`).

Database changes are applied automatically at start.

An older server answers the short links' `PUT` with 405 and stores nothing: the page then says the server does not offer short links yet, and CLI 0.6.0 exits 5 with the same message. Short links need CLI 0.6.0; older versions report them as damaged without using them up.

Update the server before you let anyone use a newer CLI or a newer copy of the page against it. A new blob format (version 2, padded to fixed sizes, with an optional passphrase) is up to 16,418 bytes; this version of the server accepts that, while an older server refuses blobs above 16,412 bytes with 413, which a new client produces for every secret above 4,092 bytes (the largest of the four padded sizes). An older instance's page also shows links of the new format as incomplete (nothing is used up). Links of the old format keep opening everywhere.

With Compose, the same `docker compose up -d --build` command as in the quick start does steps 2 to 4. With plain Docker, stop and remove the old container (`docker stop onetime`, `docker rm onetime`), then run the build and run commands again. This update order **(not tested)** as a whole; the single commands are the ones from the sections above.

With systemd, do not copy over the old folders: `cp -r` merges, so assets of the old build (`dist-selfhost/assets/main-<old hash>.js`) stay behind. Replace the folders instead, from the folder with the new build:

```sh
sudo systemctl stop onetime
sudo rm -rf /opt/onetime/dist-server /opt/onetime/dist-selfhost /opt/onetime/migrations
sudo cp -r dist-server dist-selfhost migrations /opt/onetime/
sudo chmod -R a+rX /opt/onetime
sudo systemctl start onetime
```

The database is not in `/opt/onetime` (it is in `/var/lib/onetime`), so it stays. Run in a temporary folder with an old install containing a stale asset: after the `rm` and `cp` only the new files were there **(tested in a temporary folder; the `systemctl` lines not tested)**.

## Command-line client

The `onetime` CLI works with any instance. Point it at yours with `--server` or `ONETIME_SERVER`:

```sh
onetime send --server https://onetime.example
ONETIME_SERVER=https://onetime.example onetime get
```

Or download the CLI from your own instance. That copy already uses your origin by default **(tested, with an http://localhost instance)**:

```sh
curl -fsSL https://onetime.example/cli/onetime.mjs -o onetime && chmod +x onetime
curl -fsSL https://onetime.example/cli/onetime.mjs.sha256 -o onetime.mjs.sha256
```

The README explains how to check the download with `sha256sum`.

Links from any instance open with any CLI copy, because `get` uses the origin in the link. The CLI needs Node 22 or newer; the server needs Node 22.13 or newer. Links made with this version (formats `2`, `2p`, `2f`, `2fp`) need CLI version 0.3.0 or newer; older copies report them as damaged without using them up. A file above 1 MiB needs 0.4.0: 0.3.0 refuses the reply as too large only after the link is used up, so raise `ONETIME_MAX_FILE_BYTES` above 1 MiB only for people who have updated.

## Files

People can send one file per link, from the page or with `onetime send --file`, up to `ONETIME_MAX_FILE_BYTES` (default 256 KiB, at most 5 MiB). The file's name, type and contents are encrypted in the browser or the CLI; the database sees only that a blob is a file and its padded size class. A file link lasts at most `ONETIME_MAX_FILE_TTL` seconds (default 1 hour, like the hosted service): the server refuses blobs over 16,418 bytes with a longer expiry (409 with `maxTtl`). The page never displays a file; it only offers it as a download.

Clients learn both values from `GET /api/limits`, which answers `{"maxFileBytes": 262144, "maxFileTtl": 3600, "maxTextBytes": 16384}` with your settings (`maxFileBytes` is 0 when files are off). Older clients without that call keep to the hosted limits (256 KiB, 1 hour), so they cannot use more than that.

Five run-time settings control files (see [Run-time settings](#run-time-settings)):

- `ONETIME_MAX_FILE_BYTES` is the largest file in bytes (default 262,144, ceiling 5,242,880; a larger value stops the server with exit code 2). `0` turns files off.
- `ONETIME_MAX_FILE_TTL` is the longest life of a file in seconds (60 to 604,800, default 3,600).
- `ONETIME_MAX_STORED_BYTES` caps the bytes of all stored blobs together (default 400,000,000).
- `ONETIME_MAX_LARGE_BYTES` lets blobs over 16,418 bytes (files over about 16 KB) in only while the total stays at or below this value (default 200,000,000), so they cannot take the room texts need. It must hold at least one blob of the largest file (5,243,298 bytes at the ceiling), or the server stops with exit code 2. `0` turns files off, like `ONETIME_MAX_FILE_BYTES=0`: the two settings are one switch, and if either is `0` the server reports `maxFileBytes: 0`, answers 413 for bodies over 16,418 bytes, and files up to about 16 KB (which fit a text-sized blob) still work.
- `ONETIME_MAX_UPLOADS` limits uploads handled at once (default 16); more get 503 with `Retry-After: 5`.

Memory: each upload in progress is held about three times in memory (under 1 MB at the 256 KiB default, about 16 MB at 5 MiB), so `ONETIME_MAX_UPLOADS` bounds upload memory: 16 uploads at 5 MiB can take about 250 MB. On a small VM with a high file limit, lower `ONETIME_MAX_UPLOADS` (for example to 4) and `ONETIME_MAX_LARGE_BYTES`. The proxy body limit has to allow the largest blob, see [Reverse proxy and HTTPS](#reverse-proxy-and-https).

Without a rate limit, anyone can fill the file budget with one-day uploads; files over about 16 KB are then refused (503) until some expire or are opened. Texts keep working.

## Short links

Short links (a 12-character code or 6 words instead of a long link, text only, at most 1 day) need nothing to configure. The server stores them through `PUT /api/secrets/<id>` (the proxy must let `PUT` through, see above), counts that as an upload for `ONETIME_MAX_UPLOADS`, and refuses anything larger than a text or longer than 1 day. When a short secret is deleted (revealed or expired and purged), its id is kept in the `burnt` table, without any data, until 7 days after the secret's expiry time (at most 8 days after it was made), so nobody can store another secret under a code that was already used. The table is created by migration `0004_short.sql`, which runs automatically at start, and is purged on later API requests like expired secrets.

Short links are weaker than normal links: whoever gets a copy of the database (the file, its WAL, a backup or a snapshot) can test code guesses offline against all short-link ids in it, including the kept ids of opened ones. Protect backups accordingly. The README and the how-it-works page give the numbers.

## Abuse reports

If you offer the instance to other people, you are responsible for it, including what people send through it. Set `ONETIME_OPERATOR_CONTACT` so the privacy page's "Reporting abuse" section (`/privacy#abuse`) and the "Report abuse" link in the page footer lead to you. Without it, the section says the contact is not published. Whether running a public upload service brings legal duties where you are is for you to check; this guide is not legal advice.

You cannot see what a link holds, and you should never open a reported link with its key. Delete it by id instead, from a checkout of the source (the tool is not in the Docker image):

```sh
node tools/burn-id.mjs https://onetime.example '<id or link>'
```

It takes the id from an id, an `<id>.<key>` fragment or a full link, drops the key without printing or sending it, sends `POST /api/secrets/<id>/reveal`, throws the answer away and prints `deleted` or `not stored`. Exit codes: 0 for either answer, 2 usage, 5 network or server error. Ask reporters to send the link without its last part (the key).

A short link (`#s.<code>`) shows no id, and its code is also the key, so reporters should never send the code. They open the code on the page (the link, or the "Have a code?" field; this does not use it up), open "Report abuse" and send the report id shown there (22 characters); give that id to the tool like any other. If a reporter sends a code anyway, the tool also takes it, as 12 characters (`k7mq-x2fp-9dtw`) or 6 words, bare, as `s.<code>` or as the whole link: it derives both possible ids on your machine (this takes about a second), sends only those, and never fetches or opens the secret. For words it reads the list from `src/web/wordlist.ts`, so run it from a checkout. Do not keep the code after the deletion.

## Settings reference

### Build settings

Set these when you build (Docker build args, Compose environment, or the environment of `pnpm build:selfhost`).

| Variable | Needed | Meaning |
|---|---|---|
| `ONETIME_ORIGIN` | yes | The exact origin people type, e.g. `https://onetime.example`. No path, no trailing slash. `http` is accepted only as `http://localhost:<port>`. Links, canonical tags and the CLI default use it. |
| `ONETIME_OPERATOR_NAME` | no | Your name or organisation, shown on the privacy and terms pages. |
| `ONETIME_OPERATOR_CONTACT` | no | An email address or an https URL, shown on the privacy page and published as `/.well-known/security.txt` (RFC 9116; the build sets `Expires` 11 months ahead, so rebuild at least yearly). Without it, no `security.txt` is served. |
| `ONETIME_INDEXABLE` | no | `1` writes a `robots.txt` that allows crawling, plus a sitemap. Default: `robots.txt` with `Disallow: /`, no sitemap, and `X-Robots-Tag: noindex` on every response the static site sends. |

Without the operator settings, the privacy and terms pages say "the operator of this instance" and name no one. The terms page (`/terms`) ships with default rules (forbidden content, deletion by id, limits); check that they fit how you run your instance.

### Run-time settings

Set these in the server's environment.

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` (Docker image: `0.0.0.0`) | Address to listen on. |
| `PORT` | `8080` | Port. |
| `ONETIME_DIST` | `dist-selfhost` next to `dist-server/` (image: `/app/dist-selfhost`, systemd layout: `/opt/onetime/dist-selfhost`) | Folder with the built site (`pnpm build:selfhost`). The server refuses to start if it has no `_selfhost.json`, for example the Pages `dist/`. Relative paths are resolved against the working directory. |
| `ONETIME_DB` | `./data/onetime.db` (image: `/data/onetime.db`, systemd unit: `/var/lib/onetime/onetime.db`) | Database file. Its folder is created with mode 0700. |
| `ONETIME_MAX_STORED` | `20000` | Most secrets stored at once (expired ones not yet purged count; they are purged on the next create). Creating a secret answers 503 when full. While more than 80 % of it is in use, a link that lasts longer than 1 day is refused with 409 and `maxTtl`. |
| `ONETIME_MAX_STORED_BYTES` | `400000000` | Most bytes of all stored blobs together (1000000 to 1000000000000). Creating answers 503 when a new blob would go over it. |
| `ONETIME_MAX_LARGE_BYTES` | `200000000` (or `ONETIME_MAX_STORED_BYTES`, if that is lower) | Blobs over 16,418 bytes are stored only while all blobs together stay at or below this (0 to `ONETIME_MAX_STORED_BYTES`, and at least one blob of `ONETIME_MAX_FILE_BYTES`). `0` turns files off (as does `ONETIME_MAX_FILE_BYTES=0`): those bodies get 413, files up to about 16 KB still work. |
| `ONETIME_MAX_FILE_BYTES` | `262144` | Largest file in bytes (0 to 5242880). Above 5 MiB the server refuses to start (exit code 2). `0` turns files off. The body limit and the request timeout follow from it; set the proxy body limit to match (see Reverse proxy). Reported by `GET /api/limits`. |
| `ONETIME_MAX_FILE_TTL` | `3600` | Longest life of a file (a blob over 16,418 bytes) in seconds (60 to 604800). Longer requests get 409 with `maxTtl`. The hosted service uses the same 3600. |
| `ONETIME_MAX_UPLOADS` | `16` | Uploads (`POST /api/secrets`) handled at once (1 to 1000). More get 503 with `Retry-After: 5`. |
| `ONETIME_MAX_CONNECTIONS` | `1000` | Most open connections (1 to 100000). Further connections are closed on arrival until some close, so idle sockets cannot exhaust the process. Keep it above the number your reverse proxy keeps open. |

## Troubleshooting

### By exit code

The server writes the reason to stderr (`docker logs`, or `journalctl -u onetime`).

| Exit code | Meaning | What to do |
|---|---|---|
| 0 | Clean stop after SIGTERM or SIGINT. | Nothing. |
| 1 | Any other start-up error, printed as `onetime: could not start (<code>)`. A second stop signal while shutting down also exits 1. | Read the code in brackets, for example a permission problem on the database folder. |
| 2 | Bad settings, a missing or wrong site folder, or Node older than 22.13. | Fix the value named in the message. "has no _selfhost.json" means the folder is not a self-host build: build with `pnpm build:selfhost`, not `pnpm build`. |
| 3 | The database is locked by another process: "Only one onetime server may use it." | Another server uses the same database. Stop it. See the warning at the top. |

### Other problems

- **The page loads, but creating or opening a secret fails.** The page is served over plain http on an address other than `localhost`. Browsers block the encryption there. Use HTTPS.
- **Links point to the wrong address.** `ONETIME_ORIGIN` was wrong at build time. Build again with the right origin.
- **Container shows "starting" for a while.** The first health check runs after 30 seconds.
- **Health check by hand:** `GET /healthz` answers 200 `ok`.
- **Expired secrets are still in the database.** Expected. Expired secrets are never handed out, but their rows are removed on later API requests, not by a timer. An idle instance keeps them until the next request.
- **Deleted data on disk.** Deleted blobs are zeroed in the main database file (`secure_delete`). The WAL file next to it can still hold copies of recent encrypted blobs until SQLite folds it back into the main file; a clean stop empties it.
- **Warning at start: "folder ... has mode 755" or "onetime.db has mode 644".** The data folder or the database files can be reached by other users on the host. The server prints one line to stderr and keeps running; it never changes modes itself. It happens with a folder you made yourself or a bind mount, because only a folder the server creates gets mode 0700. Fix it with `chmod 700 <folder>` and `chmod 600 <folder>/onetime.db*` (stop the server first). The blobs are encrypted and the keys are never stored, but the files are meant to be private. The check is skipped on Windows.
- **Creating always fails with 500, `/healthz` answers 503, the log says `CounterMissingError`.** The `stats` row that counts stored secrets is missing (a damaged or hand-edited database). The server refuses creates rather than ignore the cap. Stop the server, open the database file with `sqlite3`, and run `INSERT INTO stats (id, stored, bytes) SELECT 1, COUNT(*), COALESCE(SUM(length(blob)), 0) FROM secrets;`, then start it again.
- **The counter is wrong (503 "full" with few secrets, or the cap is never reached).** Triggers keep `stats.stored` and `stats.bytes` equal to the number of rows in `secrets` and the total length of their blobs, so drift only comes from outside edits. Stop the server and run `UPDATE stats SET stored = (SELECT COUNT(*) FROM secrets), bytes = (SELECT COALESCE(SUM(length(blob)), 0) FROM secrets) WHERE id = 1;`. If the row is missing, use the INSERT above instead.
- **Logs.** The app writes no request lines. Check that your proxy does not either, and that no Docker or journal setting adds them.

## What was tested

The project ran these checks on 2026-11-19 on Linux with Docker 26.1.4, Node 22.22.1 on the host and Node 24 in the image. The image has since moved to Node 26; on 2026-12-21 the build, health check, create and reveal round trip and the backup command for a plain volume were run again on it. The rest below is from the first run:

- **Docker image:** builds with `ONETIME_ORIGIN` (refuses without it). Image size 172 MB (181 MB with Node 26). Runs with a read-only root, no capabilities and `no-new-privileges`: healthy, uid 1000, data folder 0700, database and WAL files 0600, no `-shm` file, one start-up line in the log.
- **API round trip** with curl against the container: create, check, reveal once, second reveal refused. Security headers and caching headers as on the public site.
- **Stop and lock:** `docker stop` took about half a second, exit code 0. A second container on the same volume refused to start with exit code 3.
- **Compose:** starts with `ONETIME_ORIGIN=http://localhost:8080`, health check 200, read-only root, capabilities dropped, `no-new-privileges`, restart policy set, `robots.txt` with `Disallow: /`. Refuses without `ONETIME_ORIGIN`.
- **Caddy** (local CA) and **nginx** (self-signed certificate) in containers in front of the app: HTTPS reaches the app, full round trip, 413 on a 70 KB body (with the old 64 KB limit), no access-log lines and no secret ids in the proxy logs (nginx only after removing the image's default site).
- **systemd unit:** `systemd-analyze verify` passes; `systemd-analyze security` rates it 1.3 OK. The unit was not started.
- **Without Docker:** the three folders copied to a temporary location and started with `node dist-server/server.mjs`: health check 200, data folder 0700, database 0600, ExperimentalWarning on Node 22. The operator settings appear on the privacy page.
- **CLI** downloaded from the container: checksum OK, `send` and `get` work with `--server` and `ONETIME_SERVER`, a second `get` reports the secret as already opened, and without a server option it uses the built-in origin.
- **Backup:** `tar` of the volume after `docker stop` holds the database; the final command with `umask` and `chown` was run on a plain named volume (archive owned by the host user, mode 0600). With a Compose test project, the volume name found with `docker inspect` is the prefixed one, the archive made with `umask 077` and an in-container `chown` belongs to the host user with mode 0600, and `--user` with a host uid other than 1000 fails with "Permission denied". The test project, its volume and its image were removed afterwards.
- **systemd layout, in a temporary folder:** replacing the three folders removes stale assets of the old build; `chmod -R a+rX` turns `drwx------`/`-rw-------` copies into `drwxr-xr-x`/`-rw-r--r--`.
- **Start-up warning:** a world-readable data folder makes the server print one line to stderr and keep running; a folder it creates itself prints nothing.

Not tested by the project: starting the systemd unit, `chown` for bind mounts, certbot and acme.sh, a public CA certificate with Caddy, proxy rate limiting, the Compose recreate order, pnpm via corepack on a bare host, restoring a backup, arm64 images, AWS EC2 and Lightsail instances, Azure VMs, and macOS or Windows hosts.
