# Fiber notes

What we learned running FNN and its browser node. Everything here was seen with unpatched **FNN v0.10.1** and **`@nervosnetwork/fiber-js` 0.10.1**.

> **All measurements so far are from a private local CKB chain, not testnet.** No testnet payment hash has been recorded yet, and none of the bugs below has been reported upstream yet. Both are needed to close week 1.

## Week 1 decisions

| Question | Decision |
| --- | --- |
| FNN release | v0.10.1, pinned by checksum in `scripts/fetch-bins.sh` |
| Events or polling | **Poll `get_invoice`.** See below |
| Can the shop pay a browser node with keysend and `custom_records`? | Yes. `node lab/spike.ts` proves it end to end |

**Why polling.** FNN has its own event stream (`subscribe_store_changes` over WebSocket), but it does not replay what you missed while disconnected, so a poll would be needed anyway to be sure. Polling alone was as fast: over five invoices, a 50 ms poll saw `Paid` after 168 to 273 ms and the event stream after 161 to 263 ms. The service polls every second. FiberFlow itself was **not** tested; this comparison is against FNN's own events.

**The keysend.** The shop opens a private one-way channel to the browser node and sends 2.5 CKB with the sale's payment hash in custom record `0x1`. Local run: payment `0x6c2a09e9b4eab00832c4d9120851a8999c10346c63a271c8466aa6e20fec190a` succeeded and the browser balance went from 0 to 2.5 CKB.

## Likely bugs, to report upstream

| # | What happens | What ShareCut does | Issue |
| --- | --- | --- | --- |
| 1 | **The browser node does not notice that its peer died.** Kill the shop node and restart it: `list_peers` in the browser still lists the shop, and it never reconnects (watched for 30 s). If a payment was in flight, both sides then force-close the channel 30 s after it was sent (`inactive for a time, shutting down it forcefully`), and the payment stays `Inflight` until the chain settles it | The page compares its own view with the shop's. If they disagree for 5 s, it calls `disconnect_peer` and `connect_peer`. The payment in flight then completes in about 10 s | Not filed |
| 2 | `send_payment` can return an RPC error after it has stored the payment, so an error does not mean "not sent" | Every unclear result is looked up before anything is sent again | Not filed |
| 3 | `list_payments` and `get_payment` can disagree on status. `get_payment` still says `Inflight` while any part of the payment is unresolved | Only `get_payment` is trusted to say a payment failed | Not filed |
| 4 | The TypeScript types in fiber-js leave out `one_way` on channels | Not used in the page | Not filed |
| 5 | The browser logs `Failed to save address to peer store: unable to extract peer id` when the address has no `/p2p/` part. Harmless | Nothing | Not filed |

To reproduce 1: run `node lab/failure-lab.ts node-restart` with the `disagreeSince` check in `web/src/lib/node.ts` removed.

## Limits that shaped the design

- **A receiver needs coins first.** Each side of a CKB channel locks about 100 CKB, even in a one-way channel, so an empty wallet cannot accept one. ShareCut sends each new promoter 200 test CKB: 100 to lock, 61 for the change cell, and the rest for fees.
- **A small channel is ignored in silence.** A browser node auto-accepts a channel only if at least 100 CKB is left after the reserve of about 99 CKB. A 150 CKB channel gets no answer and no error, and the opener waits. The service refuses a `funding_ckb` below 200.
- **`keysend` has no idempotency key.** It refuses a payment hash chosen by the caller. To avoid paying twice, the service puts the sale's hash in the custom records and searches the shop node's own payments for it before every send.
- **`list_payments` is paged.** It returns 15 by default and 500 at most, ordered by hash, not time. A search must read every page.
- **Receivers can't read custom records.** No RPC or browser method shows them, so a promoter's wallet can't tell which sale a payout was for. The receipts page makes that link.
- **30 seconds of silence closes a channel.** A phone that vanishes in the middle of a payment, rather than before it, costs a force-close. The payout then waits for the chain to settle it, and is sent again only if FNN reports that it failed. This needs a testnet measurement: how long does that take?
- **16 inbound peers by default.** Every open promoter page is one. The shop node sets `max_inbound_peers` to 300.
- **`store_sync_writes` is off by default**, so a power cut can lose the last writes. Both VPS nodes turn it on.
- **The browser node is big:** 16.6 MB, or 6.0 MB with Brotli. It is loaded once and cached. It also needs `SharedArrayBuffer`, so every page is served with COOP and COEP headers.
- **Browsers need secure WebSocket.** FNN answers WebSocket on its P2P port, so a TLS proxy in front is enough.
