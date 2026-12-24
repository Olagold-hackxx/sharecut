# Failure lab

<!-- Written by lab/failure-lab.ts. Do not edit by hand. -->

**18 of 18 required runs passed, plus 3 of 3 extra runs. Double payouts: 0. Missed payouts: 0.**

Run on 2026-12-24 16:54 UTC, against unpatched FNN v0.10.1 and the official browser node (`@nervosnetwork/fiber-js` 0.10.1).

**These runs used a private local CKB chain, not public testnet**, so the payment hashes below cannot be looked up by anyone else. Failures such as killing the shop node are caused for real, on real nodes. D2 still needs a testnet run.

Each run is judged from outside the payout service:

- **Payouts** counts the successful payments on the shop node that carry the sale's hash.
- **Wallet** is how much the balance rose in the wallet inside the promoter's browser. It must match the 5% cut exactly.

To repeat everything, see "Failure lab" in the [README](README.md).

## Failures found and fixed

| Scenario | What went wrong | Cause | Fix |
| --- | --- | --- | --- |
| The shop node restarts mid-payout | The payout stayed in flight for over a minute, and Fiber force-closed the promoter's channel. Nothing was paid twice | The browser node did not notice the shop node had died, so it never reconnected (bug 1 in [FIBER_NOTES.md](FIBER_NOTES.md)) | The promoter page compares its view with the shop's, and redials after 5 s of disagreement |
| The channel runs out of balance | The promoter never became ready, so the runs could not start | The test used a 150 CKB channel, which browser nodes ignore without an error | The service refuses a `funding_ckb` below 200 |

## 1. The same Paid event arrives twice

Script: `node failure-lab.ts duplicate-paid`

Expected: The second event is ignored. One payout.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x928b8749c9e94632cfd276e0b2f0bce21c8802e0881200d82110d717f74494ed` | `0x748231fec82eff3941289b3f046ee48b07eb5a80d3604d8bf14929f67d3d7f66` | 2.5 CKB | Pass. log shows the second Paid was ignored (12 s) |
| 2 | `0x2ae665ddf54c0354a31bf1f02dd8d93f425c8b2ca9f7417badb27340a98af5ec` | `0xf76dbff4dc98f7b88489fce6ffcf50ed1879b5e9e1bfc3834810b48d2a0fa2a5` | 2.5 CKB | Pass. log shows the second Paid was ignored (12 s) |
| 3 | `0x7ea88d819890151abf4b2d78b40532509eea276ff9736938c6ca50fadd1d94bd` | `0x18ab521e2b06ba6f68a9dc26ae34212ab41ff56517a49c773fed5ed56862bd2a` | 2.5 CKB | Pass. log shows the second Paid was ignored (12 s) |

## 2. The service crashes between writing the record and sending the payment

Script: `node failure-lab.ts crash-before-send`

Expected: After a restart the payout is sent, once.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0xb1508773f4a3fe7cf88d620fea6f3b21d37433a9f523454fb655618ff669ec9e` | `0x6078d528ab62db75adbdd610760e15e43f5151cc5ac580f86da8ed5e8dc64a48` | 2.5 CKB | Pass. crashed with 0 payments on the node (18 s) |
| 2 | `0x14176ff2e34a197b13ba093b6b1fbd04bc5b6fdaa2d816c02035c790c17ac8ac` | `0x992f24da2adfd34e147158c057b238fc82a43afdfba1993b451c651218357ecf` | 2.5 CKB | Pass. crashed with 0 payments on the node (18 s) |
| 3 | `0xbdbefa081667d204d59c8e11200b65e4921f8ae95d2223ae603f6251358b015c` | `0x904eb4424f08807e13341c343c1cbc4aac4a0885061f53f41af84927d11fa58f` | 2.5 CKB | Pass. crashed with 0 payments on the node (18 s) |

## 3. The shop node restarts mid-payout

Script: `node failure-lab.ts node-restart`

Expected: The payment in flight is followed to its end, not sent again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x5697a27a182ec265f1ba84ccbeb0e4dfd4616785ddc9ce5b4a3891b49a1a77bc` | `0x8f9bedd4e86587cbaedca43cbbbd1f592942b03020c05760a5cb9013fbaef905` | 2.5 CKB | Pass. node killed while 0x8f9bedd4… was Inflight (25 s) |
| 2 | `0xb9c1b178c637d21f31a8021aa6a81491a0b41d55f9bf68cfca49c2460a1e5ff8` | `0xc718816b227bc2a193f866985e47a8c7659022ca25d569429afeb452c1cb9831` | 2.5 CKB | Pass. node killed while 0xc718816b… was Inflight (25 s) |
| 3 | `0x659ad23d147c8d9d5ff29b281eb688086cc874abb79b4c95b0b31d6aae5d6170` | `0x75f8b9dbe3f5684f0ef474fbff9b0497548831299fc0672daeb3a39691d068b8` | 2.5 CKB | Pass. node killed while 0x75f8b9db… was Inflight (25 s) |

## 4. The promoter's tab is closed when a payout is due

Script: `node failure-lab.ts tab-closed`

Expected: The payout waits, and arrives after the page is opened again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0xebeff8c1a2046aa2448fe49081292687778983e4e8fe752a753b401070549534` | `0xef602f8710fc8802c7b67a48719f5c6ac8c463f74e73fe78c82eae51be88b4fe` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (16 s) |
| 2 | `0x94763c1597fb53b5aef012d310801722dc82ef4ec4e6ff1dbeaac92d376e3e15` | `0xb631485e0d3444865cd4438919974b277e3e2829bf4586e694d1bfe0ce084fae` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (16 s) |
| 3 | `0x2efba11f9d19220d30369881f849eb6ca8e1dac7b7c92fe2d2ecc1bb960584ba` | `0xc7efc299810f0f6b2512eda780a05b195694b0fa7782a185b964f2ca3964e118` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (16 s) |

## 5. The promoter's channel runs out of balance

Script: `node failure-lab.ts channel-empty`

Expected: The service opens another channel, then pays once.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x0cef5c0d55945c09bd488c79b3f8557a7d2364079a22fcf5a888bba870ae776f` | `0x0649a8c9f614cdfdd3b9b89218f68a1ea756b30e23cceaa209f692f22ec1d4a1` | 90 CKB | Pass. queued as channel_low; channels 1 → 2 (18 s) |
| 2 | `0x3bc4245c2be82b2404747a224991ad00b1d9c3dd503bc18064323cbe8ea4964a` | `0xd8619d9fe03e5d25193a5ef9ce3e82d699318e35efc8a26576c7ed304f2dcefd` | 90 CKB | Pass. queued as channel_low; channels 2 → 3 (16 s) |
| 3 | `0xd1dc685d49bdab2d7469b83d1e7cd137ac90248cdc2b3ab4893908b4802e53eb` | `0x032ac56e1336a59b6d569631527e2473c4a4cd9c1e076ae79213e358c5a7db93` | 90 CKB | Pass. queued as channel_low; channels 3 → 4 (16 s) |

## 6. The sale invoice expires before it's paid

Script: `node failure-lab.ts invoice-expired`

Expected: No sale, no payout, and a late payment is refused.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0xb5934759a449b5c415903d3eacafb17acbc25de04cea2722c8a0e133a10ec78a` | none | 0 CKB | Pass. late payment refused by the node (13 s) |
| 2 | `0x6717990dedb83730b1fa8bb0b7fb08ecaa5434f8e30882b6e3b094e5a5c8befc` | none | 0 CKB | Pass. late payment refused by the node (13 s) |
| 3 | `0x95a4c76854894ccee701b67bfba0b0b82d145ad5b21c99e74782daaedeccd12b` | none | 0 CKB | Pass. late payment refused by the node (13 s) |

## 7. Extra: the service crashes after sending, before saving the payment hash

Script: `node failure-lab.ts crash-after-send`

Expected: After a restart the payment is found in list_payments, not sent again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x52d341f8abfd530b17c0562b9bd7e7c8652c956d1d4c2f9329fd1973fba95f5b` | `0x1c23f0a62672f302ec269334d00e64fc5e4b81a0b09f99c65d2f27e9b62c3d9b` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |
| 2 | `0x8566a58b9e2589e55ba7b9ca4439900f156a2d53b0b0aa4b1b07bdde3032ceba` | `0xc13d430c995f46559e00624e161eccb555d7741d289cc100b8e56b4ea977bf39` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |
| 3 | `0x2d7d827faaed4ee004d21a781d74551d682f2844c187fa6b83e23bf13a83e323` | `0xd6faad10840d25091c7150aa5ee51de2447606847a7c5ae406f692d73f73f8ca` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |
