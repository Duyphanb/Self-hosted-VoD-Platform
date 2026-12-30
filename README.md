# Self-hosted Video-on-Demand Platform

Yuumé is a self-hosted video-on-demand platform. A modular monolith handles the catalogue, accounts and playback.
A dedicated worker encodes video into HLS. Viewers stream through Nginx and the authenticated HLS proxy.

## Sprint 8 · Library, Player Core and Viewer UI

[Release v0.8.0](https://github.com/Duyphanb/Self-hosted-VoD-Platform/releases/tag/v0.8.0) adds series navigation,
personal libraries, ratings, custom lists, recommendations and Vietnamese subtitles. Admins can review subtitles
and preview the current READY asset for each episode. Asset activation and expanded Preview remain planned under #371.

[Auto Next](docs/testing/SERIES.md#auto-next-828) offers a cancellable three-second countdown for eligible episodes
in both player builds. Native controls remain the default. Turn off Auto Next in [Settings](docs/testing/SERIES.md#settings-840).

The [Sprint 8 closeout](docs/testing/SPRINT-8-CLOSEOUT.md#definition-of-done) records 22 passes in scope, one exception
for the timing of layout approvals and four [manual checks](docs/testing/SPRINT-8-CLOSEOUT.md#manual-acceptance-and-approval-history)
deferred until after Sprint 9. The exception applies only to Sprint 8.

### Earlier releases

| Sprint | Delivered |
| --- | --- |
| 1 · Foundation | Repository and service foundations (`v0.1.0`). |
| [2 · Authentication](docs/testing/SPRINT-2-CLOSEOUT.md) | Registration, login, refresh-token rotation, logout, role-based access, profile endpoints and authentication pages. |
| [3 · Movie catalogue](docs/testing/SPRINT-3-CLOSEOUT.md) | Admin management of movies, genres and people, plus viewer list and detail pages. |
| [4 · Upload](docs/testing/SPRINT-4-CLOSEOUT.md) | Admin upload, private raw storage, RabbitMQ handoff and the Nginx edge. See [ADR-010](docs/architecture/adr/ADR-010.md) and the [ADR index](docs/architecture/README.md#adr-index). |
| [5 · Worker](docs/testing/SPRINT-5-CLOSEOUT.md) | FFprobe and FFmpeg, single-quality HLS in the private `vod-hls` bucket, READY and FAILED states, startup recovery and a non-root worker. |
| [6 · Streaming](docs/testing/SPRINT-6-CLOSEOUT.md) | Authenticated HLS, hls.js playback, PostgreSQL progress, resume, Continue Watching and browser sessions with an HttpOnly refresh cookie and bounded server-side revocation. |
| [7 · Content model and search](docs/testing/SPRINT-7-CLOSEOUT.md) | [Titles, franchises and episodes](docs/architecture/adr/ADR-013.md), [search, suggestions and aliases](docs/architecture/adr/ADR-015.md), the [500-title fixture](docs/testing/SPRINT-7-SEED-TIMINGS.md), the first UI overhaul and the frontend development proxy. |

## Stack

- Java 21, Spring Boot 4.x, Maven multi-module
- React 18, TypeScript, Vite, Tailwind CSS, TanStack Query
- PostgreSQL, RabbitMQ, PGSTY Silo (MinIO-compatible object storage)
- FFmpeg, FFprobe, HLS, Nginx
- Docker Compose for local development and the Oracle Cloud Free Tier VPS demo baseline

## Repository Layout

```text
frontend/
backend/
worker/
deploy/
docs/
```

See `AGENTS.md` for repository rules and `docs/INDEX.md` for the source-of-truth documentation map.

## Run the Local Stack

### Prerequisites

- Docker Engine with Docker Compose V2
- Enough local resources to build and run the ten Compose services
- On Windows, WSL2 with Docker access enabled

Run all commands from the repository root.

Object storage uses digest-pinned PGSTY Silo for both server and initialization, with its admin console disabled. See the [ADR-004 addendum](docs/architecture/adr/ADR-004.md#runtime-addendum) and [backup/restore runbook](docs/deployment/README.md#object-storage-backup-and-restore). For end-to-end playback verification, see [Current Scope](#current-scope).

### 1. Create the local environment file

PowerShell:

```powershell
Copy-Item .env.example .env
```

Bash:

```bash
cp .env.example .env
```

The committed `.env.example` contains placeholders only. Before sharing the stack or using persistent data, replace at least `JWT_SECRET`, every `POSTGRES_*_PASSWORD` and `RABBITMQ_*_PASSWORD`, `MINIO_SECRET_KEY`, and the independent `MINIO_BACKEND_*`/`MINIO_WORKER_*` credentials in the ignored `.env` file, each with its own value. Storage root keys are reserved for bootstrap and explicit operator maintenance; [scoped application policies](docs/architecture/INFRASTRUCTURE.md#storage-identities-and-policies) are provisioned by minio-init.

Each service receives only its own identity (#106): `POSTGRES_USER` and `RABBITMQ_USERNAME` are the bootstrap superuser and broker administrator, `postgres-init` provisions the `POSTGRES_OWNER_*` role for Flyway and the `POSTGRES_BACKEND_*`/`POSTGRES_WORKER_*` roles for the applications, and the broker loads the `RABBITMQ_BACKEND_*`/`RABBITMQ_WORKER_*` users. Leave `SPRING_DATASOURCE_URL` unset; the backend and worker derive it from `POSTGRES_HOST`, `POSTGRES_PORT` and `POSTGRES_DB`, as Flyway does. See [Service identities and network](docs/architecture/INFRASTRUCTURE.md#service-identities-and-network).

Do not commit `.env`. Rerunning `minio-init` overwrites and re-enables the configured scoped storage users, including their secrets; changing an access key leaves the old user valid until explicitly removed. PostgreSQL and RabbitMQ credentials follow the [service identity rotation](docs/deployment/README.md#service-identity-rotation) procedure. Follow the [storage identity rotation and revocation runbook](docs/deployment/README.md#storage-identity-rotation-and-revocation) for existing volumes.

### 2. Build and start

Choose one configuration. Use the same Compose files for startup, status, LAN changes, logs and shutdown.

**Base stack.** From the repository root, run

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up --build -d
```

**With poster and backdrop uploads.** The base stack alone returns HTTP 503 for new artwork uploads.
Review the [artwork runbook](docs/deployment/README.md#admin-poster-and-backdrop-operations-303-pr3) first.
Keep `WORKER_IMAGE_LANE_ENABLED=false`. On a fresh local stack, build the worker image before starting
the sandbox that uses it.

```bash
docker compose --env-file .env -f deploy/docker-compose.yml build worker
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.sandbox.yml up --build -d
```

For an existing sandbox installation, follow the runbook before replacing the worker or supervisor.
For **every subsequent Compose command** on this stack, include
`-f deploy/docker-compose.sandbox.yml` immediately after `-f deploy/docker-compose.yml`.

On first start, Compose builds the application images, applies the Flyway migrations, creates the three private Silo buckets and starts the long-lived services.

### 3. Check service status

For the base stack, run

```bash
docker compose --env-file .env -f deploy/docker-compose.yml ps -a
```

For the artwork stack, include both files to see the additional `media-sandbox` service.

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.sandbox.yml ps -a
```

Both configurations should report the following states.

- `postgres`, `rabbitmq`, `minio`, `backend`, `worker`, `frontend`, and `nginx` are running and healthy.
- `postgres-init`, `flyway` and `minio-init` have exited successfully with status code 0.

### 4. Verify the public routes

The commands below assume the default `NGINX_HTTP_PORT=127.0.0.1:80`, which publishes the edge on host port 80 of the loopback interface only: `http://localhost/` works from the same machine, but other devices cannot reach it (see [LAN access for a demo](#lan-access-for-a-demo)). If you configure another host port, keep the loopback address and include the port in each URL; for example, `NGINX_HTTP_PORT=127.0.0.1:8088` serves `http://localhost:8088/`. Nginx forwards the browser-visible host, port and scheme. Auth also checks an explicit Origin allowlist (ADR-012): add every browser-facing origin, including a non-default port, to `CORS_ALLOWED_ORIGINS` (default `http://localhost,http://localhost:5173`). For the example use `http://localhost:8088,http://localhost:5173`. This auth check is separate from CORS; no CORS credentials are enabled.

To use admin features locally, register an account and promote it with the [first administrator procedure](docs/deployment/README.md#first-administrator).

For a repeatable local catalogue, use the [development catalogue fixture](docs/testing/README.md#development-catalogue-fixture). It includes a first-admin wrapper, a curated seed and the 500-title timing workload.

```bash
curl --fail http://localhost/
curl --fail http://localhost/api/v1/health
curl --fail http://localhost/actuator/health
```

On Windows PowerShell, use `curl.exe` instead of the `curl` alias. The API health response should report `{"status":"UP"}`. Use aggregate `/actuator/health` for deployment readiness, including storage and the other integrated dependencies; the availability-only `/actuator/health/readiness` group is not that readiness signal. Health responses expose no dependency details.

## Local Ports and Routes

Nginx is the only service published to the host by the local Compose file, and by default only on the loopback interface (`127.0.0.1`).

| Host URL or port | Destination | Purpose |
|---|---|---|
| `http://localhost/` | frontend:80 | Frontend single-page app |
| `http://localhost/api/v1/*` | backend:8080 | Public API route |
| `http://localhost/actuator/health` | backend:8080 | Aggregate deployment readiness |
| `http://localhost/hls/*` | backend:8080 | Authenticated HLS proxy route |
| `${NGINX_HTTP_PORT:-127.0.0.1:80}` | nginx:80 | Configurable host HTTP address and port, loopback only by default |

These service ports are not published to the host. Nginx and the frontend share `vod_edge`; only Nginx and the backend share `vod_proxy`. The backend also joins the `internal: true` `vod_internal` network with the data stores and worker. The frontend cannot reach the backend directly. The proxy link defaults to `10.94.250.0/29`, with Nginx `.2` and backend `.3`; override `VOD_PROXY_SUBNET`, `VOD_PROXY_NGINX_IP` and `VOD_PROXY_BACKEND_IP` together if it overlaps another network (see [proxy network configuration](docs/deployment/README.md#proxy-network-configuration)):

| Service | Internal port |
|---|---:|
| PostgreSQL | 5432 |
| RabbitMQ | 5672 |
| Silo S3 API (`minio`) | 9000 |
| Backend | 8080 |
| Worker | 8081 |
| Frontend | 80 |

### Browser authentication

Login and refresh return the access token and profile in JSON and set an HttpOnly, Secure, SameSite=Strict `vod_refresh` cookie. Refresh and logout send no body and require an allowed `Origin`. The SPA keeps access tokens only in memory and restores them once through the cookie after reload. It removes the old token storage on startup. An unsuccessful sign-out remains pending with a retry action, including after reload. Blocked storage and browsers without Web Locks display a single-tab limitation notice.

If your local `.env` predates Issue 6.9, explicitly update it to `CORS_ALLOWED_ORIGINS=http://localhost,http://localhost:5173`, adding any non-default edge origin. Keeping only `http://localhost:5173` makes login from the Compose edge return 403 `ORIGIN_NOT_ALLOWED`; see the [upgrade steps](docs/deployment/README.md#upgrade-from-before-issue-69). Production lists its public HTTPS origin.

### Frontend development

Start the [local Compose stack](#run-the-local-stack) with its Nginx edge. From `frontend/`, use Node 22.22.2 or a
later Node 22 release (`nvm use` with a compatible version manager), then run:

```bash
npm ci
npm run dev
```

Open `http://localhost:5173` for hot reload. Vite proxies `/api/v1` and `/hls` to the Compose edge at
`http://localhost` by default. Leave `VITE_API_BASE_URL` unset so browser requests use relative URLs.
`VOD_DEV_PROXY_TARGET` is a server-only environment variable set in the shell that starts Vite.

For an edge on port 8088, set these values in the Compose `.env` and recreate the affected services:

```dotenv
NGINX_HTTP_PORT=127.0.0.1:8088
CORS_ALLOWED_ORIGINS=http://localhost:8088,http://localhost:5173
```

Then run `VOD_DEV_PROXY_TARGET=http://localhost:8088 npm run dev` in Bash, or use PowerShell:

```powershell
$env:VOD_DEV_PROXY_TARGET = 'http://localhost:8088'
npm run dev
```

Vite forwards the browser's `Origin` through Nginx. ADR-012 requires an exact allowlist entry for
`http://localhost:5173` (included by default). Add any other browser-facing origin you use, including
its scheme and port. For example, browsing on `http://127.0.0.1:5173` requires its own entry.

To verify the setup, sign in, reload and sign out at `http://localhost:5173`. In browser DevTools,
check that login and the bootstrap refresh return 200, logout returns 204 and clears `vod_refresh`,
and reloading after logout leaves you signed out. Login and refresh set a host-only cookie with
`Path=/api/v1/auth`, `HttpOnly`, `Secure`, and `SameSite=Strict` under the default configuration.
Open an authenticated page or play a ready title and check that protected API and HLS requests use
the same Vite origin and carry the access bearer.

Use one UI origin per browser profile. The Compose UI (`http://localhost`) and the Vite UI share the `vod_refresh`
cookie, because cookies ignore ports, but not their refresh locks. Refreshing in both at once can trip ADR-012's
refresh-replay protection, which revokes that browser session and signs both local UIs out. Sessions on other
devices are not affected.

Dev and `npm run preview` bind to loopback by default. Preview serves the built files on port 4173.
`npm run dev:lan` and `npm run preview:lan` explicitly bind to all interfaces. `dev:lan` makes the API
and HLS routes reachable from the network through the proxy, even while Nginx stays on loopback. Before
you run it, replace the published `JWT_SECRET` and the other placeholders as in step 1 of
[LAN access for a demo](#lan-access-for-a-demo), recreate the backend, and use it only on a trusted
network. Signing in from other devices still needs HTTPS, as that section explains.

From the repository root, `python deploy/tests/frontend-build-context-smoke.py` checks that a
synthetic `.env` marker is absent from both the Docker context and the built frontend bundle.

### LAN access for a demo

**Plain HTTP over a LAN address cannot sign in.** The refresh cookie requires `Secure`; disabling it is allowed only when every allowed origin is loopback. The steps below expose public routes only. Use HTTPS (#136) and allow its public origin for an authenticated demo on other devices.

The edge stays on loopback by default because the local `JWT_SECRET` in `.env.example` is a public placeholder: anyone who can reach the edge could sign their own access tokens for any user, including administrators. To let other devices on a trusted network reach the stack:

1. In `.env`, replace `JWT_SECRET` with a random value of at least 32 bytes that is not the placeholder, for example the output of `openssl rand -base64 48` (available in Git Bash and WSL). Also replace the other placeholders listed in [step 1](#1-create-the-local-environment-file).
2. In `.env`, publish the edge on the network: `NGINX_HTTP_PORT=80` listens on every interface, and `NGINX_HTTP_PORT=192.168.1.20:80` (your machine's LAN address) listens on that address only. If you choose a host port other than 80, include it in the browser URL as in [step 4](#4-verify-the-public-routes).
3. Recreate the affected containers with the same configuration you started. Tokens signed with the previous secret stop working. Sign in again only from an allowed loopback or HTTPS origin.

   For the base stack, run

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml up -d
   ```

   For the artwork stack, use both files to keep the sandbox enabled.

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.sandbox.yml up -d
   ```

4. Open `http://<your-LAN-address>/` from the other device. The host firewall may need to allow inbound connections on that port.

Set `NGINX_HTTP_PORT` back to `127.0.0.1:80` when the demo ends. Production sets `NGINX_HTTP_PORT=80` explicitly; see [Edge Port Binding](docs/deployment/README.md#edge-port-binding).

## Logs and Shutdown

### With the artwork sandbox

Include both files so the logs cover the sandbox and shutdown removes its container.
Append a service name to `logs -f` to follow only that service. Stop following logs with Ctrl+C.

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.sandbox.yml logs -f
```

To stop the stack while retaining named-volume data, run

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.sandbox.yml down
```

### Base stack only

Follow all logs:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml logs -f
```

Follow one service:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml logs -f backend
```

Stop the stack while retaining named-volume data:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml down
```

To deliberately delete all local PostgreSQL, RabbitMQ, and MinIO data and start clean:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml down --volumes
```

The last command is destructive and cannot recover data from the deleted Docker volumes.

## Current Scope

The complete upload -> RabbitMQ -> transcode -> HLS playback flow is implemented. The required CI stack smoke encodes an upload to READY HLS and fetches it through Nginx, and the required `chrome-playback` check (on pull requests and pushes to `main`, also manually dispatchable; see [docs/testing/README.md](docs/testing/README.md)) plays it in Google Chrome. A healthy stack alone does not prove that flow; those smokes do.

The [1.5-second p95 target](docs/requirements/NFR.md#mvp-performance-targets) applies only to the first catalogue
list or search request through Nginx after aggregate health reports `UP`. The test uses 500 titles, the backend
limits from `deploy/docker-compose.prod.yml`, warm PostgreSQL and OS caches, and at least 30 restarts per endpoint.
See the [cold-start measurements](docs/testing/CATALOG-COLD-START.md) for #321. Target-host checks for encoding,
uploads and mixed playback load remain with #124, #180 and #233.

The production Compose overlay is a baseline for the later VPS deployment phase. Object-storage backup/restore and digest rollback are documented; HTTPS provisioning and public deployment remain deferred to Phase 5.
