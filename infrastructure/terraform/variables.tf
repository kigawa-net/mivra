variable "aws_region" {
  description = "Region for SES sending and receiving. Must be a region that supports SES receiving."
  type        = string
  default     = "ap-northeast-1"
}

variable "ses_sender_user_name" {
  description = "Existing IAM user that mivra-sender uses to call SES."
  type        = string
  default     = "mivra-sender"
}

variable "ses_ingest_bucket_name" {
  description = "S3 bucket the SES receipt rule writes raw mail to."
  type        = string
  default     = "mivra-ses-ingest"
}

variable "sns_topic_name" {
  description = "SNS topic the receipt rule notifies."
  type        = string
  default     = "mivra-ses-ingest"
}

variable "ses_receive_domains" {
  description = "Customer domains whose MX points at the SES inbound endpoint. One receipt rule per domain. Empty means no rules (receiving disabled)."
  type        = list(string)
  default     = []
}

variable "ses_ingest_reader_user_name" {
  description = "IAM user the admin Worker uses to read stored mail back from S3."
  type        = string
  default     = "mivra-ingest"
}

variable "manage_active_receipt_rule_set" {
  description = "Whether to make mivra-ingest the account's active receipt rule set. An account has exactly one active set, so enabling this replaces any existing one."
  type        = bool
  default     = true
}
