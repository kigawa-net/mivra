provider "cloudflare" {
  alias     = "kigawa"
  api_token = var.kigawa_cloudflare_api_token
}

provider "cloudflare" {
  alias     = "fusha"
  api_token = var.fusha_cloudflare_api_token
}
