# Opens the hosted n8n editor through an SSH tunnel (the editor is never exposed publicly).
# Then browse to http://localhost:5680 . Close this window to end the tunnel.
ssh -i "$env:USERPROFILE\.ssh\stitchly_azure" -N -L 5680:127.0.0.1:5678 azureuser@stitchly-api.southindia.cloudapp.azure.com
