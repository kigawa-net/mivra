# Shared secret used by the external-domain relay to call the admin import API.
# The value is generated once and written to both Workers with `wrangler secret put`
# (the Cloudflare provider v5 has no standalone worker-secret resource).
#
# NOTE: `special` is true only to match the imported live value. `terraform import`
# records special=true in state; setting false would force a replacement and rotate
# the secret both Workers already share. Do not touch this without rotating both sides.
resource "random_password" "import_token" {
  length  = 64
  special = true
}
