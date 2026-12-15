#!/usr/bin/env bash
# Limits what the waha container can reach through its internet network (bridge "br-waha-out"): DNS and HTTPS (443) to public
# addresses only. Not this server, not other private networks, not Azure's metadata/identity service (169.254.169.254).
#   sudo /opt/stitchly/scripts/waha-firewall.sh           apply now (safe to repeat)
#   sudo /opt/stitchly/scripts/waha-firewall.sh install   also apply at every boot, before Docker starts any container
#   sudo /opt/stitchly/scripts/waha-firewall.sh check     exit 0 if the rules are in place (used by health.sh)
#   sudo /opt/stitchly/scripts/waha-firewall.sh remove    take everything away again
set -euo pipefail
IF=br-waha-out
CHAIN=WAHA-EGRESS
DNS=168.63.129.16 # Azure's resolver; only port 53 of it
UNIT=/etc/systemd/system/stitchly-waha-firewall.service
ipt() { iptables -w 10 "$@"; }
detach() {
  while ipt -D DOCKER-USER -i $IF -j $CHAIN 2>/dev/null; do :; done
  while ipt -D INPUT -i $IF -j DROP 2>/dev/null; do :; done
}
case "${1:-apply}" in
check)
  ipt -C DOCKER-USER -i $IF -j $CHAIN 2>/dev/null && ipt -C INPUT -i $IF -j DROP 2>/dev/null && [ "$(ipt -S $CHAIN | tail -1)" = "-A $CHAIN -j DROP" ]
  ;;
remove)
  detach; ipt -F $CHAIN 2>/dev/null || true; ipt -X $CHAIN 2>/dev/null || true
  if [ -f $UNIT ]; then systemctl disable stitchly-waha-firewall.service; rm $UNIT; systemctl daemon-reload; fi
  ;;
apply|install)
  ipt -N DOCKER-USER 2>/dev/null || true # Docker keeps and uses the chain when it exists already
  ipt -N $CHAIN 2>/dev/null || true
  ipt -I $CHAIN 1 -j DROP # closed while the rules are written
  ipt -C DOCKER-USER -i $IF -j $CHAIN 2>/dev/null || ipt -I DOCKER-USER 1 -i $IF -j $CHAIN
  ipt -C INPUT -i $IF -j DROP 2>/dev/null || ipt -I INPUT 1 -i $IF -j DROP
  while [ "$(ipt -S $CHAIN | wc -l)" -gt 2 ]; do ipt -D $CHAIN 2; done
  ipt -A $CHAIN -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
  ipt -A $CHAIN -d $DNS -p udp --dport 53 -j RETURN
  ipt -A $CHAIN -d $DNS -p tcp --dport 53 -j RETURN
  for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 168.63.129.16/32 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/3; do ipt -A $CHAIN -d $net -j DROP; done
  ipt -A $CHAIN -p tcp --dport 443 -j RETURN
  ipt -A $CHAIN -j DROP
  ipt -D $CHAIN 1
  if [ "${1:-}" = install ]; then
    cat > $UNIT <<'U'
[Unit]
Description=Outbound limits for the Stitchly WAHA container
After=ufw.service
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/stitchly/scripts/waha-firewall.sh

[Install]
WantedBy=multi-user.target
U
    systemctl daemon-reload; systemctl enable --now stitchly-waha-firewall.service
  fi
  "$0" check && echo "WAHA outbound limits are in place"
  ;;
*) echo "Usage: waha-firewall.sh [apply|install|check|remove]"; exit 1 ;;
esac
