# Opens WAHA's private dashboard through an SSH tunnel (it has no public port or route).
# Then browse to http://localhost:3001/dashboard . Close this window to end the tunnel.
$key = "$env:USERPROFILE\.ssh\stitchly_azure"
$server = 'azureuser@stitchly-api.southindia.cloudapp.azure.com'
# The container's address can change when it is recreated. Not waha-egress: the firewall blocks the server there.
$lookup = 'sudo docker inspect -f ''{{(index .NetworkSettings.Networks \"stitchly_waha-gateway\").IPAddress}}'' stitchly-waha-1'
$ip = "$(ssh -i $key $server $lookup)".Trim()
if ($ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Write-Error 'WAHA was not found on the server.'; exit 1 }
Write-Host 'Tunnel open: http://localhost:3001/dashboard (press Ctrl+C to close it)'
ssh -i $key -N -o ExitOnForwardFailure=yes -L "127.0.0.1:3001:${ip}:3000" $server
