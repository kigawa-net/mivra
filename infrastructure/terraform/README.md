# Terraform Infrastructure

AWS-side resources for Mivra, managed as code. Cloudflare-side resources
(D1, R2, Queues, Workers) are still created with Wrangler; see
[`../cloudflare/`](../cloudflare/) and [`docs/operations/`](../../docs/operations/).

## What it manages

| File | Resources |
| --- | --- |
| `import_token.tf` | `random_password.import_token`: the shared secret the relays use against `POST /import/messages` |
| `ses-send.tf` | `mivra-ses-send` inline policy on the existing `mivra-sender` IAM user (`ses:SendEmail` + `ses:SendRawEmail`, region-scoped) |
| `ses-receive.tf` | S3 bucket + SES write policy, SNS topic + SES publish policy, receipt rule set, one receipt rule per domain in `ses_receive_domains`, the active rule set, and a read-only `mivra-ingest` IAM user for the admin Worker |

It deliberately does **not** manage: the SES sending identity (already verified),
SES production access (a manual request), or IAM access keys (they would sit in
plaintext in the state file).

## Usage

Requires AWS credentials with rights over IAM, S3, SNS and SES
(`aws login`, then `aws sts get-caller-identity` to confirm).

```bash
cd infrastructure/terraform
terraform init
terraform plan -var 'ses_receive_domains=["example.com"]'
terraform apply -var 'ses_receive_domains=["example.com"]'
```

Domains with no entry get no rule, so receiving stays off until a domain is
listed. Adding a customer later is `terraform apply` with the longer list.

## After apply (still manual)

```bash
# 1. Read the generated values
terraform output -raw ses_ingest_topic_arn
terraform output -raw ses_ingest_reader_user

# 2. Make up the ingest token first (SNS can only carry credentials in the
#    subscription URL, so the value must exist before subscribing)
SES_INGEST_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
aws sns subscribe --topic-arn "$(terraform output -raw ses_ingest_topic_arn)" \
  --protocol https --region ap-northeast-1 \
  --notification-endpoint "https://mivra-admin.kigawa.net/import/ses?token=${SES_INGEST_TOKEN}"

# 3. Access key for the read-only user (once), then store all three secrets
aws iam create-access-key --user-name "$(terraform output -raw ses_ingest_reader_user)"
printf '%s' "$SES_INGEST_TOKEN" | pnpm --filter mivra-admin exec wrangler secret put SES_INGEST_TOKEN --env production
pnpm --filter mivra-admin exec wrangler secret put AWS_ACCESS_KEY_ID --env production
pnpm --filter mivra-admin exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production
```

`SES_INGEST_REGION` / `SES_INGEST_BUCKET` are already set as Worker vars in
`apps/admin/wrangler.toml` (staging and production).

## Notes

- State is local (`*.tfstate` is gitignored). Do not commit it: since
  `import_token` it holds a live secret.
- `manage_active_receipt_rule_set` defaults to true. An account has exactly one
  active rule set, so set it to false if this account already receives mail
  through another set.
- The account ID is read from `aws_caller_identity`, never written down: this
  repository is public.
