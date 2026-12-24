# Running on a VPS (testnet)

> These files have been checked for syntax, but not yet run on a real server. The same nodes, settings and service have been run on testnet from a development machine. Expect to fix something on the first go, and update this page when you do.

You need an x86-64 Ubuntu or Debian server with 2 GB of RAM, and two DNS names pointing at it: one for the site (`sharecut.example.com`) and one for the Fiber node (`fiber.example.com`). Open ports 80, 443 and 8228. **Keep 8227 and 8237 closed**: they control the nodes and their coins. They listen on localhost only.

**1. Build.** Install Rust, Node 22.18 or newer and Caddy, then:

```bash
git clone https://github.com/Olagold-hackxx/sharecut /opt/sharecut && cd /opt/sharecut
scripts/fetch-bins.sh fnn
(cd service && cargo build --release)
(cd web && npm ci && npm run build)
```

**2. Install.** Creates a `sharecut` user, three fresh keys and the systemd units:

```bash
sudo /opt/sharecut/deploy/install.sh
```

Put your Fiber domain in `/etc/sharecut/sharecut.toml` and both domains in `/etc/caddy/Caddyfile` (start from `deploy/Caddyfile`).

**3. Start.**

```bash
sudo systemctl enable --now fnn@shop fnn@hosted sharecut sharecut-export.timer && sudo systemctl reload caddy
```

**4. Fund three wallets** from the [testnet faucet](https://faucet.nervos.org). The service logs both node addresses when it starts:

```bash
journalctl -u sharecut | grep 'node ready'
```

The third wallet sends promoters their starter CKB. Print its address:

```bash
sudo /opt/sharecut/.cache/bin/ckb-cli util key-info --privkey-path /var/lib/sharecut/grant.key
```

| Wallet | Pays for | Roughly |
| --- | --- | --- |
| Shop node | Channels to promoters and all payouts | 600 CKB per promoter, plus 5% of sales |
| Hosted node | Demo payments and the invoices that mirror pilot sales | 50,000 CKB to start, set by `funding_ckb` |
| Starter grants | 200 CKB for each new promoter | 200 CKB per promoter |

₦1 is 0.01 test CKB, so one ₦5,000 sale moves 50 CKB from the hosted node to the shop node. Lower `funding_ckb` under `[hosted_node]` if the faucet can't cover it.

**5. Check.** Open the site, join as a promoter on your phone, wait for "Ready", and buy with your own link.

## Day to day

Add a pilot shop. This prints the link to open on the shop's phone, once:

```bash
sudo -u sharecut /opt/sharecut/service/target/release/sharecut -c /etc/sharecut/sharecut.toml add-shop iya-basira "Iya Basira Foods"
```

Compare every payout with what the shop node really sent. It fails if any sale was paid twice:

```bash
sudo -u sharecut /opt/sharecut/service/target/release/sharecut -c /etc/sharecut/sharecut.toml audit
```

Yesterday's log is written to `/var/lib/sharecut/pilot-logs/` at 00:10 every night. Copy the files into `pilot-logs/` and commit them. On the last day, wait for the final file before running the summary.

**Never restore an old copy of `/var/lib/sharecut/shop`, `hosted` or `sharecut.db`.** An old Fiber database can lose channel funds, and an old ShareCut database forgets payouts. (If that happens anyway, the service searches the node's own payment list before it sends, so sales already paid are not paid again.)
