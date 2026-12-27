# Deploying Open Syndicator

A small, single-organization deployment on one Linux host with Docker. Open Syndicator is an early
proof of concept; read the status note in the [README](../README.md) first.

## What you need

| Service       | Required | Notes                                                                   |
| ------------- | -------- | ----------------------------------------------------------------------- |
| Postgres 16+  | yes      | Managed (Neon, Supabase, RDS, ...) or self-hosted. 18 is what dev uses. |
| S3-compatible | yes      | Cloudflare R2 works. The local disk store refuses to run in production. |
| SMTP provider | yes      | Any provider with SMTP credentials (Postmark, SES, Mailgun, ...).       |
| Docker host   | yes      | Runs migrate, api, worker and web from `docker-compose.prod.yml`.       |
| Reverse proxy | yes      | Terminates TLS (Caddy example below).                                   |
| ClamAV        | optional | Virus scanning of uploads; needs about 1.5 GB of RAM.                   |

The images:

| Image     | Runs                                        | Needs                                          |
| --------- | ------------------------------------------- | ---------------------------------------------- |
| `migrate` | SQL migrations, then exits                  | `DATABASE_OWNER_URL`                           |
| `api`     | Fastify API on :4000 (not published)        | `DATABASE_URL`, secrets, S3, `APP_ORIGIN`      |
| `worker`  | pg-boss jobs: email outbox, K-1s, reports   | as api, plus `DATABASE_OWNER_URL` and `SMTP_*` |
| `web`     | Next.js on :3000; proxies `/api` to the api | nothing at runtime                             |

All are built from the one [`Dockerfile`](../Dockerfile) and run as the unprivileged `node` user.
The api, worker and migrate images run the TypeScript sources with `tsx` (no separate compile
step); the web image is a Next.js standalone build.

## 1. Database and roles

The app uses three roles (see the comments in
[`packages/db/deploy/create-roles.sql`](../packages/db/deploy/create-roles.sql)):

- `os_owner` runs migrations and owns the tables (and pg-boss's schema);
- `os_app` is what the API and worker query as; row-level security applies to it;
- `os_definer` (no login, `BYPASSRLS`) owns a few `SECURITY DEFINER` functions that must work
  before a tenant is known: creating and resolving organizations, accepting invitations, and the
  worker's job discovery.

Create an empty database (`open_syndicator`) in your provider's console or with
`CREATE DATABASE open_syndicator;`, then, as the provider's admin user, connected to that database:

```sh
OWNER_PW=$(openssl rand -hex 24); APP_PW=$(openssl rand -hex 24)
psql "postgres://ADMIN:PASSWORD@HOST:5432/open_syndicator?sslmode=require" \
  -v owner_password="$OWNER_PW" -v app_password="$APP_PW" \
  -f packages/db/deploy/create-roles.sql
echo "owner: $OWNER_PW  app: $APP_PW"   # put these into the URLs below, then clear your scrollback
```

The script is all-or-nothing, and it ends by checking that `os_definer` really has `BYPASSRLS`.

**Provider requirements.** The admin user must have `CREATEROLE` and be allowed to create a
`BYPASSRLS` role: a superuser, or on Postgres 16+ a role that has `BYPASSRLS` itself (Postgres
reports "Only roles with the BYPASSRLS attribute may create roles with the BYPASSRLS attribute"
otherwise). Without `BYPASSRLS` the definer functions see no rows, signup and invitations break,
and the worker finds no work, so there is no safe way around it. Check before you pick a provider:
`SELECT rolsuper, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user;`.
A plain Postgres on a VPS (superuser `postgres`) always works. Managed services differ by plan and
version, so verify with that query rather than relying on this list: Supabase's `postgres` role and
Neon's default role have historically had `BYPASSRLS`/`CREATEROLE`; on Amazon RDS the master user
is not a superuser, so confirm it can create a `BYPASSRLS` role on your engine version.

Other things the script sets up that a superuser hides in development: `os_owner` is a member of
`os_definer` (migrations transfer function ownership to it), and `os_definer` has `CREATE` on
schema `public` (required to own functions there). Migrations have been tested against a fresh
Postgres 18 where the admin had only `CREATEROLE CREATEDB BYPASSRLS`.

**Connection strings.** Use the provider's direct (session) endpoint, not a transaction-mode pooler
(PgBouncer in transaction mode): pg-boss and the migration runner need session semantics. Add
`?sslmode=require` (or `verify-full`) for anything that leaves the host.

**Running Postgres yourself in the same compose project** (optional): add a service like the dev
one in `docker-compose.yml`, without the `ports:` line and without mounting `docker/init` (that
script has dev passwords). Create the roles with the script above
(`docker compose -f docker-compose.prod.yml exec -T postgres psql -U postgres -d open_syndicator -v ... -f - < packages/db/deploy/create-roles.sql`),
use `@postgres:5432` in the URLs, and add `postgres: { condition: service_healthy }` to the
`migrate` service's `depends_on`:

```yaml
postgres:
  image: postgres:18
  restart: unless-stopped
  # Admin password from your shell or a .env file next to the compose file, not .env.production.
  environment: { POSTGRES_PASSWORD: "${POSTGRES_ADMIN_PASSWORD:?}", POSTGRES_DB: open_syndicator }
  volumes: [pgdata:/var/lib/postgresql]
  healthcheck: { test: ["CMD-SHELL", "pg_isready -U postgres"], interval: 5s, retries: 30 }
```

(and `pgdata:` under the top-level `volumes:`).

## 2. Environment file

`docker-compose.prod.yml` reads `.env.production` (or the file in `ENV_FILE`). `.env.example`
documents every variable. Start from it with fresh secrets:

```sh
node scripts/setup-env.mjs --out .env.production   # or copy .env.example and use openssl
chmod 600 .env.production
```

`setup-env` fills `KEK_BASE64`, `HMAC_KEY_BASE64` and `SESSION_SECRET` with 32 random bytes each,
which is suitable for production, but every other value it writes is a development default. Edit:

| Variable                                                                  | Production value                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `DATABASE_OWNER_URL`                                                      | `postgres://os_owner:...@HOST:5432/open_syndicator?sslmode=require` |
| `DATABASE_URL`                                                            | `postgres://os_app:...@HOST:5432/open_syndicator?sslmode=require`   |
| `KEK_BASE64`, `HMAC_KEY_BASE64`, `SESSION_SECRET`                         | generated (`openssl rand -base64 32`)                               |
| `APP_ORIGIN`                                                              | `https://invest.example.com` (no trailing slash)                    |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`     | your provider's SMTP settings                                       |
| `MAIL_FROM`                                                               | `Example Capital <investors@example.com>`                           |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | your bucket (see R2 below)                                          |
| `CLAMAV_HOST`                                                             | `clamav` if you run the scan profile                                |
| `ALLOW_SIGNUP`                                                            | leave `false`                                                       |

Delete the `TEST_DATABASE_*` lines. The compose file sets `NODE_ENV=production`, hides
`DATABASE_OWNER_URL` from the api container (only migrate and the worker get it), and gives the web
container no env file at all.

**Keys.** `KEK_BASE64` encrypts tax IDs and `HMAC_KEY_BASE64` indexes them: lose either and those
fields are gone for good; change either and existing values become unreadable. Store both in a
password manager or secret store, separately from database backups. Changing `SESSION_SECRET`
signs everyone out.

**Origins and WebAuthn.** Everything is served from one origin, `APP_ORIGIN`: the browser calls
`/api/...` on the web app, which forwards to the API, so cookies stay first-party. An `https://`
origin turns on Secure cookies. The WebAuthn relying party ID defaults to `APP_ORIGIN`'s hostname
(`invest.example.com`); passkeys are bound to it, so pick the final hostname before anyone
registers one. Set `WEBAUTHN_RP_ID` only to use a parent domain (`example.com`) and
`WEBAUTHN_RP_NAME` to change the name shown in passkey prompts.

`API_ORIGIN` is where the web app forwards `/api`. Next.js compiles it into the build, so it is a
Docker build argument (`http://api:4000` in `docker-compose.prod.yml`), not a runtime setting.
Rebuild the web image if the api service's address changes.

## 3. Build and start

```sh
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps        # migrate: exited (0); others: running/healthy
docker compose -f docker-compose.prod.yml logs -f worker
```

`migrate` runs first on every `up` and exits; api and worker wait for it to succeed, and web waits
for the api health check. The web app is published on `127.0.0.1:3000` for the reverse proxy
(`WEB_PORT` changes that). To upgrade: `git pull`, then the same `up -d --build`.

## 4. TLS with Caddy

Run Caddy on the host (or as another compose service) in front of the web app. It gets and renews
certificates automatically. Point DNS for the hostname at the server and open ports 80 and 443.

```caddyfile
invest.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}
```

Do not expose the web app or the API without a proxy like this. The API trusts `X-Forwarded-For`
for rate limiting; Caddy replaces any client-supplied value with the real client address, which is
what makes that safe. The API is never published; nothing outside the compose network should reach
port 4000.

## 5. Email (SMTP)

Any provider that offers SMTP works. Typical settings: `SMTP_PORT=587`, `SMTP_SECURE=false` (the
connection is upgraded with STARTTLS), or `SMTP_PORT=465`, `SMTP_SECURE=true`. Put the provider's
SMTP username and password (often an API key) in `SMTP_USER`/`SMTP_PASSWORD`.

Send from a domain you control and verify it with the provider: publish its SPF record (or
include) and DKIM keys in DNS, and add a DMARC record (start with `p=none`). Without them, capital
call notices and K-1 emails will land in spam. The worker sends from an outbox table every minute
and retries failures with backoff; `docker compose ... logs worker` shows `[outbox] sent=... failed=...`.

## 6. File storage (Cloudflare R2)

Follow [File storage in production](../README.md#file-storage-in-production) in the README: a
private bucket, a token scoped to it, a lifecycle rule for `exports/`, and a CORS rule allowing
`PUT` with `Content-Type` from `APP_ORIGIN` (browsers upload straight to the bucket).

## 7. Virus scanning (optional)

```sh
# in .env.production: CLAMAV_HOST=clamav
docker compose -f docker-compose.prod.yml --profile scan up -d
```

The first start downloads signatures (a few minutes). Scanning fails closed: while ClamAV is down
or still starting, uploads are marked as errors and cannot be published, so only set
`CLAMAV_HOST` when the `scan` profile is running.

## 8. The first admin

Self-service signup is off. Create your organization and its first admin inside the api container:

```sh
docker compose -f docker-compose.prod.yml exec api \
  node --import tsx scripts/create-admin.ts \
  --email you@example.com --name "Your Name" --org "Example Capital" --slug example
```

A random password is printed once (or pass `-e ADMIN_PASSWORD=...` after `exec`). Sign in at
`APP_ORIGIN/login` and enroll an authenticator app or passkey, which GP roles require.

## 9. Backups

- **Database.** Use your provider's automated backups with point-in-time recovery. Self-hosted:
  a nightly `pg_dump -Fc` as `os_owner` copied off the server (roles are cluster-wide, so keep
  `create-roles.sql` to recreate them before restoring), and test a restore.
- **Files.** Documents live only in the bucket. Copy it to a second bucket or provider on a
  schedule (for example `rclone sync`), with credentials the app does not have.
- **Keys.** `KEK_BASE64` and `HMAC_KEY_BASE64` are needed to read any restored database; back them
  up separately (see above). Store `.env.production` itself the same way.

## Trying it on Vercel

For testing on your own, not for real investors. Vercel runs the web app and the API as one project;
the background worker runs on your computer when you need it. Hobby is for non-commercial use, and
its cron jobs run at most daily, too rarely for the worker.

1. **Database.** Follow section 1 (create the roles, use the direct endpoint), then run the
   migrations from your computer. Vercel never runs them, so repeat this after pulling new ones:

   ```sh
   DATABASE_OWNER_URL='postgres://os_owner:...@HOST/open_syndicator?sslmode=require' pnpm db:migrate
   ```

2. **Storage.** Set up a bucket (section 6). The API won't start in production without one.
3. **Project.** Import the repository with Root Directory `apps/web` and the Next.js preset. Keep
   "Include source files outside of the Root Directory" on, choose Node.js 24, and pick a function
   region near the database.
4. **Environment variables**, for the Production environment only, so preview deployments can't reach
   this database: `DATABASE_URL` (the `os_app` role), `KEK_BASE64`, `HMAC_KEY_BASE64`,
   `SESSION_SECRET`, `APP_ORIGIN` (the exact `https://` address), the `S3_*` values, and
   `ENABLE_EXPERIMENTAL_COREPACK=1` so Vercel uses the pnpm version in `package.json`. Do not set
   `API_ORIGIN`, and do not add `DATABASE_OWNER_URL`: the API doesn't need it.
5. **Worker.** Put the same values in `.env.vercel` (ignored by git), plus `DATABASE_OWNER_URL` and
   `NODE_ENV=production`. With `SMTP_HOST=localhost` and `SMTP_PORT=1025`, Mailpit from
   `docker compose up -d mailpit` catches every email at http://localhost:8025. Then:

   ```sh
   pnpm --filter @os/worker exec tsx --env-file=../../.env.vercel src/main.ts
   ```

   While it is stopped, emails, K-1 batches and reports wait in the queue.

6. **First account**, which needs no email:

   ```sh
   pnpm --filter @os/api exec tsx --env-file=../../.env.vercel scripts/create-admin.ts \
     --email you@example.com --name "Your Name" --org "Example Capital" --slug example
   ```

Limits: request bodies stop at 4.5 MB, so a CSV import near the app's 5 MB limit fails (documents
upload straight to the bucket). Login rate limits are counted per server instance, so they are looser
than on a single server.

### Marketing page

`apps/site` is plain HTML and CSS with no build step, served from its own Vercel project so that the
root domain and the app deploy separately. A push to `main` publishes it.

1. Import the repository a second time with Root Directory `apps/site`. `apps/site/vercel.json` sets
   everything else, and there are no environment variables.
2. Under the project's domains, add the root domain, and `www` as a permanent (308) redirect to it.
3. At the DNS host, add the records Vercel shows: an `A` record for the root and a `CNAME` for `www`.
   On Cloudflare, set both to "DNS only". Leave the `MX` and `TXT` records alone, since email uses
   them.

The page's login links and canonical address are written into `index.html` and `vercel.json`. Change
them if you host it on another domain.

## Known limitations

- **ACH/NACHA export.** Investors confirm bank details for each distribution; account numbers
  are encrypted with `KEK_BASE64` and erased after payment (QUESTIONS.md #40). The worker must be
  running for the hourly erase sweep and for the request emails.
- The OpenAPI UI is served publicly at `/api/docs` (it documents the API; it grants no access),
  except on Vercel, where it is left out.
