$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
}
if (-not (Test-Path "node_modules")) {
  pnpm install
}
pnpm build
Start-Process "http://127.0.0.1:3002"
pnpm start
