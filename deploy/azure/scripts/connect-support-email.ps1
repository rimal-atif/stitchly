# Connects the dedicated Stitchly support Gmail account to Chatwoot ("Stitchly Email"). Run it yourself: it asks for the
# account's 16-letter Gmail app password, which goes straight to the server over SSH and is not shown or saved on this PC.
ssh -t -i "$env:USERPROFILE\.ssh\stitchly_azure" azureuser@stitchly-api.southindia.cloudapp.azure.com 'sudo bash /opt/stitchly/scripts/setup-email-inbox.sh'
