#!/usr/bin/env bash
# Downloads the pinned, unpatched FNN release plus (for the local devnet) CKB and
# the Fiber contract binaries. Everything goes to .cache/, checked against pinned hashes.
#   scripts/fetch-bins.sh        fnn + ckb + contracts (development, failure lab)
#   scripts/fetch-bins.sh fnn    fnn only (VPS on testnet)
set -euo pipefail
cd "$(dirname "$0")/.."
FNN=v0.10.1
CKB=v0.209.0
mkdir -p .cache/bin .cache/contracts
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

check() { # file sha256
  echo "$2  $1" | sha256sum -c --quiet - || { echo "checksum mismatch: $1" >&2; exit 1; }
}

fetch_fnn() {
  curl -fsSL "https://github.com/nervosnetwork/fiber/releases/download/$FNN/fnn_$FNN-x86_64-linux-portable.tar.gz" -o "$tmp/fnn.tgz"
  check "$tmp/fnn.tgz" a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7
  tar xzf "$tmp/fnn.tgz" -C .cache/bin
}
fetch_ckb() {
  curl -fsSL "https://github.com/nervosnetwork/ckb/releases/download/$CKB/ckb_${CKB}_x86_64-unknown-linux-gnu-portable.tar.gz" -o "$tmp/ckb.tgz"
  check "$tmp/ckb.tgz" 11c29c752293dbad1504ead2ec14f85e9b732f09e51a87d318d9ccf46d3f5e34
  tar xzf "$tmp/ckb.tgz" -C .cache/bin --strip-components=1 --wildcards '*/ckb' '*/ckb-cli'
}
fetch_contract() {
  curl -fsSL "https://raw.githubusercontent.com/nervosnetwork/fiber/$FNN/tests/deploy/contracts/$1" -o ".cache/contracts/$1"
  check ".cache/contracts/$1" "$2"
}

pids=()
fetch_fnn & pids+=($!)
fetch_ckb & pids+=($!)   # ckb-cli is also what sends promoters their starter CKB
if [ "${1:-all}" != fnn ]; then
  fetch_contract auth 51d06e5c5b088424c51a6205eeede1a33054fd752a101cad0d545f32e01da33d & pids+=($!)
  fetch_contract funding-lock f87a7287e17a6ef828686129c143a79e8651b275e884edacbaa718590c227c96 & pids+=($!)
  fetch_contract commitment-lock a7762721ef239b15adbdddca8d772db6e1c001d9f81e23ccc74e1392329931d7 & pids+=($!)
fi
for p in "${pids[@]}"; do wait "$p"; done
.cache/bin/fnn --version
.cache/bin/ckb-cli --version
