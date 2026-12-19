# Outbound SES: what mivra-sender is allowed to do.
#
# mivra-sender posts raw MIME to the SES API v2 `outbound-emails` endpoint with
# `Content.Raw`. SESv2 authorizes Raw content against `ses:SendRawEmail`, not
# `ses:SendEmail`, so the policy grants both. Granting only `ses:SendEmail`
# passes review and fails on the first send with a 403.
#
# Two resources, because SES evaluates both when the request carries a
# configuration set (mivra-sender always sends `ConfigurationSetName`):
#   - identity/*            ... the From domain
#   - configuration-set/*   ... the configuration set named in the request
# Granting only the identity 403s on the configuration set, and the message is
# rejected before SES accepts it — observed 2026-12-16 as
# "not authorized to perform 'ses:SendRawEmail' on resource
#  arn:aws:ses:<region>:<account>:configuration-set/mivra-production".
#
# The Resource embeds the sending region on purpose: the region moved before
# (us-east-1 -> ap-northeast-1) and a region-scoped ARN brings the same outage
# back. The account ID is read from the caller, never written down: this
# repository is public.

data "aws_caller_identity" "current" {}

data "aws_iam_user" "sender" {
  user_name = var.ses_sender_user_name
}

resource "aws_iam_user_policy" "sender_ses_send" {
  name = "mivra-ses-send"
  user = data.aws_iam_user.sender.user_name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["ses:SendEmail", "ses:SendRawEmail"]
        Resource = [
          "arn:aws:ses:${var.aws_region}:${data.aws_caller_identity.current.account_id}:identity/*",
          "arn:aws:ses:${var.aws_region}:${data.aws_caller_identity.current.account_id}:configuration-set/*",
        ]
      },
    ]
  })
}
