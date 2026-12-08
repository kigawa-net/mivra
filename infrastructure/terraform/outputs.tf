output "import_token" {
  value     = random_password.import_token.result
  sensitive = true
}

output "ses_ingest_bucket" {
  description = "S3 bucket the SES receipt rule writes raw mail to."
  value       = aws_s3_bucket.ses_ingest.bucket
}

output "ses_ingest_topic_arn" {
  description = "SNS topic the receipt rule notifies."
  value       = aws_sns_topic.ses_ingest.arn
}

output "ses_receipt_rule_set" {
  description = "Receipt rule set holding the per-domain ingest rules."
  value       = aws_ses_receipt_rule_set.ingest.rule_set_name
}

output "ses_ingest_reader_user" {
  description = "IAM user the admin Worker uses to read stored mail from S3. Create its access key with `aws iam create-access-key --user-name <this>`."
  value       = aws_iam_user.ingest_reader.name
}
