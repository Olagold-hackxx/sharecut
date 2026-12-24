#!/usr/bin/env bash
# Sets up ShareCut on a fresh Ubuntu or Debian VPS. Run as root from /opt/sharecut, after
# building (see deploy/README.md). Safe to run again: it never replaces a key or a config.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$PWD" = /opt/sharecut ] || { echo "Clone the repo to /opt/sharecut first." >&2; exit 1; }
for f in .cache/bin/fnn .cache/bin/ckb-cli service/target/release/sharecut web/dist/index.html; do
  [ -e "$f" ] || { echo "$f is missing. Build first." >&2; exit 1; }
done

id sharecut >/dev/null 2>&1 || useradd --system --home-dir /var/lib/sharecut --shell /usr/sbin/nologin sharecut
umask 077
mkdir -p /etc/sharecut /var/lib/sharecut/{shop,hosted}/ckb
newkey() { [ -e "$1" ] || openssl rand -hex 32 | tr -d '\n' > "$1"; }
newkey /var/lib/sharecut/grant.key
node() { # name p2p-port rpc-port extra
  # FNN encrypts the key file the first time it starts, so an existing node keeps its password.
  [ -e "/etc/sharecut/fnn-$1.env" ] && return
  newkey "/var/lib/sharecut/$1/ckb/key"
  cat > "/etc/sharecut/fnn-$1.env" <<ENV
FIBER_SECRET_KEY_PASSWORD=$(openssl rand -hex 24)
FIBER_LISTENING_ADDR=/ip4/0.0.0.0/tcp/$2
RPC_LISTENING_ADDR=127.0.0.1:$3
CKB_NODE_RPC_URL=https://testnet.ckbapp.dev/
$4
ENV
}
# FNN drops peers above 16 by default. Every open promoter page is one peer.
node shop 8228 8227 FIBER_MAX_INBOUND_PEERS=300
node hosted 8238 8237 FIBER_ANNOUNCE_LISTENING_ADDR=false
[ -e /etc/sharecut/sharecut.toml ] || cp deploy/sharecut.toml /etc/sharecut/
chown -R sharecut: /var/lib/sharecut
chown -R root:sharecut /etc/sharecut
chmod 750 /etc/sharecut; chmod 640 /etc/sharecut/*
umask 022
install -m 644 deploy/*.service deploy/*.timer /etc/systemd/system/
systemctl daemon-reload
echo "Installed. Next: set your domain in /etc/sharecut/sharecut.toml, then follow deploy/README.md from step 3."
