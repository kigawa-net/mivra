# Terraform Infrastructure

AWS-side resources for Mivra, managed as code. Cloudflare-side resources
(D1, R2, Queues, Workers) are still created with Wrangler; see
[`../cloudflare/`](../cloudflare/) and [`docs/operations/`](../../docs/operations/).

## What it manages

| File | Resources |
| --- | --- |
| `import_token.tf` | `random_password.import_token`: the shared secret the relays use against `POST /import/messages` |
| `ses-send.tf` | `mivra-ses-send` inline policy on the existing `mivra-sender` IAM user (`ses:SendEmail` + `ses:SendRawEmail`, region-scoped, on `identity/*` and `configuration-set/*`) |

It deliberately does **not** manage: the SES sending identity (already verified),
SES production access (a manual request), or IAM access keys (they would sit in
plaintext in the state file).

## Usage

Requires AWS credentials with rights over IAM and SES (`aws login`, then
`aws sts get-caller-identity` to confirm).

```bash
cd infrastructure/terraform
terraform init
terraform plan
terraform apply
```

> **SES receiving (external domains) is not deployed here.** The S3/SNS/receipt
> rule set for non-Cloudflare domains was removed on 2026-12-30 when commercial
> hosting was discontinued. The admin Worker still implements `POST /import/ses`
> for self-hosted deployments; its Terraform lives in git history.

## Notes

- State is local (`*.tfstate` is gitignored). Do not commit it: since
  `import_token` it holds a live secret.
- The account ID is read from `aws_caller_identity`, never written down: this
  repository is public.
