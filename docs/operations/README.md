# Mivra Operations & Runbook

## GitHub Actions deployment credentials

The deploy workflow sends every push to `main` and `develop` to the `staging` GitHub environment. A manual `workflow_dispatch` run deploys the selected ref to `production`. Both environments rely on two GitHub Actions **Secrets**:

| Secret | Meaning |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Least-privilege Cloudflare API token (Workers Scripts:Edit, D1:Edit, and read access to the account) |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID used by Wrangler (`e9f30fd43ef4cc3d46050e34dad5c811`) |

```bash
# Rotate the token without echoing it into shell history
gh secret set -f <(printf 'CLOUDFLARE_API_TOKEN=%s\nCLOUDFLARE_ACCOUNT_ID=%s\n' "$TOKEN" "$ACCOUNT_ID")
```

Secrets are read at run time only. Rotate the token by rerunning the command above; no workflow change is needed.

The job applies D1 migrations and deploys `mivra-web`, `mivra-admin`, `mivra-receiver`, `mivra-parser`, and `mivra-sender`. `mivra-ses-events` has no staging/production environment configuration yet, so it is not deployed by the workflow.

To deploy manually without GitHub Actions:

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=e9f30fd43ef4cc3d46050e34dad5c811
pnpm --filter mivra-web exec wrangler deploy --env production
pnpm --filter mivra-admin exec wrangler deploy --env production
```

## Database Migrations

D1 schema migrations are managed through SQL files in the `migrations/` directory.

```bash
# Apply migrations to local development D1 database
pnpm wrangler d1 migrations apply mivra-db --local

# Apply migrations to remote staging / production
pnpm wrangler d1 migrations apply mivra-db-staging --remote
pnpm wrangler d1 migrations apply mivra-db-production --remote
```

## Secret Management

Secrets must never be committed to git. Configure them with the Wrangler CLI:

```bash
# Session secret (same value on web AND admin; rotate both together)
python3 -c 'import secrets; print(secrets.token_hex(32))' \
  | pnpm --filter mivra-web exec wrangler secret put SESSION_SECRET --env production
# repeat the same value for mivra-admin:
pnpm --filter mivra-admin exec wrangler secret put SESSION_SECRET --env production

# Set AWS SES credentials on sender worker
pnpm --filter mivra-sender exec wrangler secret put AWS_ACCESS_KEY_ID --env production
pnpm --filter mivra-sender exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production
```

`SESSION_SECRET` must be identical on `mivra-web` and `mivra-admin` (they share the
`mivra_session` cookie). It deliberately lives outside `wrangler.toml`: a plain
`[vars]` entry would be readable from the Cloudflare API and would be overwritten
by every deploy. Rotating it invalidates all existing sessions, so users have to
log in again.

## Monitoring & Observability

- Workers observability logs and distributed traces are enabled in `wrangler.toml` for all Workers.
- View live stream logs using `wrangler tail`:
  ```bash
  pnpm --filter mivra-web exec wrangler tail
  pnpm --filter mivra-receiver exec wrangler tail
  pnpm --filter mivra-parser exec wrangler tail
  pnpm --filter mivra-sender exec wrangler tail
  ```
