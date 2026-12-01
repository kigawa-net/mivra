variable "kigawa_cloudflare_api_token" {
  type        = string
  description = "Cloudflare API token for the kigawa account (Workers Scripts:Edit)."
  sensitive   = true
}

variable "fusha_cloudflare_api_token" {
  type        = string
  description = "Cloudflare API token for the fusha account (Workers Scripts:Edit)."
  sensitive   = true
}

variable "kigawa_account_id" {
  type    = string
  default = "e9f30fd43ef4cc3d46050e34dad5c811"
}

variable "fusha_account_id" {
  type    = string
  default = "b80c46b496ffede233cb00210c09ffe2"
}

variable "admin_script_name" {
  type    = string
  default = "mivra-admin-production"
}

variable "relay_script_name" {
  type    = string
  default = "external-domain-mail-relay"
}
