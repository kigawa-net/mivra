# Shared secret used by the external-domain relay to call the admin import API.
# The value is generated once and written to both Workers with `wrangler secret put`
# (the Cloudflare provider v5 has no standalone worker-secret resource).
resource "random_password" "import_token" {
  length  = 64
  special = false
}
