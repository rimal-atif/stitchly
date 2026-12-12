# Allow SSH to the Stitchly VM from this computer's current public IP (run after your ISP changes your IP).
# Requires Azure CLI (az login). Replaces the single admin SSH rule; ports 80/443 are unaffected.
$az = (Get-Command az -ErrorAction SilentlyContinue).Source
if (-not $az) { $az = "$env:USERPROFILE\tools\azure-cli\bin\az.cmd" }
$ip = (Invoke-RestMethod -Uri 'https://ifconfig.me/ip' -TimeoutSec 15).Trim()
if ($ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw "Could not read the public IP" }
& $az network nsg rule update -g stitchly-production-rg --nsg-name stitchly-nsg -n Allow-SSH-Admin --source-address-prefixes "$ip/32" -o none
Write-Output "SSH now allowed from $ip only."
