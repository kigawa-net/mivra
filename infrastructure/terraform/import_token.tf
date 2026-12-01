# Shared secret used by the external-domain relay to call the admin import API.
# One generated value is written to both Workers so they always agree, and rotating
# it is a single `terraform apply`.
resource "random_password" "import_token" {
  length  = 64
  special = false
}

resource "cloudflare_workers_script_secret" "admin_import_token" {
  provider    = cloudflare.kigawa
  account_id  = var.kigawa_account_id
  script_name = var.admin_script_name
  name        = "IMPORT_TOKEN"
  text        = random_password.import_token.result
}

resource "cloudflare_workers_script_secret" "relay_import_token" {
  provider    = cloudflare.fusha
  account_id  = var.fusha_account_id
  script_name = var.relay_script_name
  name        = "MIVRA_IMPORT_TOKEN"
  text        = random_password.import_token.result
}
