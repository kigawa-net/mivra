variable "aws_region" {
  description = "Region for SES sending."
  type        = string
  default     = "ap-northeast-1"
}

variable "ses_sender_user_name" {
  description = "Existing IAM user that mivra-sender uses to call SES."
  type        = string
  default     = "mivra-sender"
}
