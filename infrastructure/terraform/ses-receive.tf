# Inbound SES (Path B in docs/operations/external-domain-ingest.md): receive mail
# for domains whose DNS is not on Cloudflare.
#
#   sender -> MX inbound-smtp.<region>.amazonaws.com (any DNS provider)
#        -> receipt rule: store raw mail in S3, notify the SNS topic
#        -> SNS -> POST https://mivra-admin.kigawa.net/import/ses?token=...
#        -> admin Worker reads the object back (SigV4) and imports it
#
# An SNS action only carries messages up to 150 KB and bounces anything larger,
# which a mailbox cannot accept. The S3 action has no such limit; SNS only
# carries the object key.

resource "aws_s3_bucket" "ses_ingest" {
  bucket = var.ses_ingest_bucket_name
}

resource "aws_s3_bucket_public_access_block" "ses_ingest" {
  bucket = aws_s3_bucket.ses_ingest.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "ses_ingest" {
  bucket = aws_s3_bucket.ses_ingest.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowSESPutObject"
        Effect    = "Allow"
        Principal = { Service = "ses.amazonaws.com" }
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.ses_ingest.arn}/*"
        Condition = {
          StringEquals = {
            "aws:Referer" = data.aws_caller_identity.current.account_id
          }
        }
      },
    ]
  })
}

resource "aws_sns_topic" "ses_ingest" {
  name = var.sns_topic_name
}

resource "aws_sns_topic_policy" "ses_ingest" {
  arn = aws_sns_topic.ses_ingest.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowSESPublish"
        Effect    = "Allow"
        Principal = { Service = "ses.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.ses_ingest.arn
      },
    ]
  })
}

resource "aws_ses_receipt_rule_set" "ingest" {
  rule_set_name = "mivra-ingest"
}

resource "aws_ses_receipt_rule" "ingest" {
  for_each = toset(var.ses_receive_domains)

  # Rule names allow alphanumerics, hyphen and underscore only; dots are not.
  name          = "mivra-ingest-${replace(each.value, ".", "-")}"
  rule_set_name = aws_ses_receipt_rule_set.ingest.rule_set_name
  recipients    = [each.value]
  enabled       = true
  scan_enabled  = true

  s3_action {
    bucket_name       = aws_s3_bucket.ses_ingest.bucket
    object_key_prefix = "${each.value}/"
    topic_arn         = aws_sns_topic.ses_ingest.arn
    position          = 1
  }
}

# An account has exactly one active rule set. Disable this when the account
# already receives mail through another set (see var.manage_active_receipt_rule_set).
resource "aws_ses_active_receipt_rule_set" "ingest" {
  count         = var.manage_active_receipt_rule_set ? 1 : 0
  rule_set_name = aws_ses_receipt_rule_set.ingest.rule_set_name
}

# Read-only user for the admin Worker (POST /import/ses fetches the stored
# object with these keys). The access key itself is deliberately NOT managed
# here: it would sit in plaintext in the state file. Create it once after
# apply (`aws iam create-access-key`) and store it with `wrangler secret put`.
resource "aws_iam_user" "ingest_reader" {
  name = var.ses_ingest_reader_user_name
}

resource "aws_iam_user_policy" "ingest_reader_s3_read" {
  name = "mivra-ses-ingest-read"
  user = aws_iam_user.ingest_reader.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${aws_s3_bucket.ses_ingest.arn}/*"
      },
    ]
  })
}
