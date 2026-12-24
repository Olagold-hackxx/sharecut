# Failure lab

<!-- Written by lab/failure-lab.ts. Do not edit by hand. -->

**18 of 18 required runs passed, plus 3 of 3 extra runs. Double payouts: 0. Missed payouts: 0.**

Run on 2026-12-24 17:34 UTC, against unpatched FNN v0.10.1 and the official browser node (`@nervosnetwork/fiber-js` 0.10.1).

**These runs used public CKB testnet.** Fiber payments happen off-chain between two nodes, so a payment hash cannot be looked up in an explorer. The transactions that opened each promoter's channel can be, and are linked under each scenario. The nodes, the service and the browsers all ran on one machine.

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
| 1 | `0x5ddef3be4a2b9fccd1bffc74fb538757657c9c76d7b302e7f11b2091ee09c81a` | `0x5d2181b0941a7b61ca185302793ce7775f6532e89f752f684cb65651cf62dc82` | 2.5 CKB | Pass. log shows the second Paid was ignored (11 s) |
| 2 | `0x9f5345fc5598f186ee34504c75cba5f9c142233ecfd61bd3107969a8471ebc93` | `0xebb3334c701b26354612edcf385d11d33cd5a71d66e9e8a2b9d770aff75b4e4a` | 2.5 CKB | Pass. log shows the second Paid was ignored (12 s) |
| 3 | `0xf1c0d28dd2c7b1d6980e15ecbe6f69076a5b7c2f1fd1850d738f47c89eff033a` | `0x5e78f8877aa2277c18dd50d28e7b771ac701f5eef7506cf61912f3abe7775555` | 2.5 CKB | Pass. log shows the second Paid was ignored (12 s) |

Channel opened on testnet: [`0xe5b8315b…d881f6`](https://testnet.explorer.nervos.org/transaction/0xe5b8315bbfd3228acdfa81851c5698be441b369d92a1b26311fc5d18aad881f6)

## 2. The service crashes between writing the record and sending the payment

Script: `node failure-lab.ts crash-before-send`

Expected: After a restart the payout is sent, once.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x5ae1257119f291e8e624e2410c5ef15c30e51238896c575bb2edd86644a5e2bb` | `0x95c4ea44860de9c63c39b7198c8f44e8d77e271570eb5a14c93971a55951bc52` | 2.5 CKB | Pass. crashed with 0 payments on the node (19 s) |
| 2 | `0x00b03e4c949c16735dc1f5d149a6279ac31ba34075c7e5850da0f1844faa941d` | `0xbf9322c57e42b3964759f8016b624692a0fa05cae99ee1271e8802b77d240e8f` | 2.5 CKB | Pass. crashed with 0 payments on the node (18 s) |
| 3 | `0x57d1abcd9b5f01843e865d385bd2e3fe108ed11b1c0937943c49d197a5f43681` | `0x19b86d7e25ef02d5bbbcb83b040452d43a73c84c118de5edbe62b477d8e51285` | 2.5 CKB | Pass. crashed with 0 payments on the node (18 s) |

Channel opened on testnet: [`0x28f90827…8d8e48`](https://testnet.explorer.nervos.org/transaction/0x28f90827d0392361036dd9fb5979656273ddd6248990968c3f396e06b88d8e48)

## 3. The shop node restarts mid-payout

Script: `node failure-lab.ts node-restart`

Expected: The payment in flight is followed to its end, not sent again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0xc8d8cf05dae41165566c0ae0a33e107a5c16b2ade0987900d7bf0a2215225f74` | `0xb189f4d6bd22b6f77652fc8c916380c49e1c7b87b75d0ef76e85e08916fb4ffe` | 2.5 CKB | Pass. node killed while 0xb189f4d6… was Inflight (25 s) |
| 2 | `0x7282c30af7f09b03c5bbad95d69dd43364d64b0c0382aaa5738429e9b324073e` | `0x078249a3ba67d43ddd8a4018b5498ee976e30c2ac25b03c17a19f5ade2ff4ddc` | 2.5 CKB | Pass. node killed while 0x078249a3… was Inflight (26 s) |
| 3 | `0x5f09eceef7063fe5867549bae26063718f1616f142cf6baa42ba12e24acb963a` | `0x3e67a2e596881e5ab0fbf1c050071c4d099d2bbdf739cc3852f5a4dbf1915116` | 2.5 CKB | Pass. node killed while 0x3e67a2e5… was Inflight (26 s) |

Channel opened on testnet: [`0xa45707ec…76d62b`](https://testnet.explorer.nervos.org/transaction/0xa45707ec2d9309e8ee65ea3f6a24c0911c83c3b42cbe68eb8fe233c6e076d62b)

## 4. The promoter's tab is closed when a payout is due

Script: `node failure-lab.ts tab-closed`

Expected: The payout waits, and arrives after the page is opened again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x057b6b5cfb8872d4f09ea66e675f98dafc43211559e0aa3043c9603ead2a0e2f` | `0xdc59668ded639c39117727d7308427df01d9d43b363380bfed36586ae02fc3d1` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (17 s) |
| 2 | `0xb4c2d941c21debaf7932ca8568db420ddceaaa9f7e352d780739de5958e4d0a8` | `0x4c1a1f0cecabb3291be76b6b9ca1df342f1ad0a4af1faa1c90d7f458a8ff2ffa` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (17 s) |
| 3 | `0x97a567754e8b320892a6e1ebb4dce1f5ebac2e3886d9a63b193e1f3586555631` | `0x869bea1bf0a857abb6ca5663a1b1c3dc7fad00c5d37d72378b8461d3018240cb` | 2.5 CKB | Pass. queued as promoter_offline, nothing sent while closed (17 s) |

Channel opened on testnet: [`0x94d98297…8d8459`](https://testnet.explorer.nervos.org/transaction/0x94d98297337426b97ba94d0f30a32340d1d883f350247fd40f1effe4bd8d8459)

## 5. The promoter's channel runs out of balance

Script: `node failure-lab.ts channel-empty`

Expected: The service opens another channel, then pays once.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0xd1521f7eb7e60c2fd8aa8926b11527a2295accaefea989a2053fa9cb056d6d36` | `0x43e9bc4c6ca5175e67a06efc6b2bcc03ec9491534f248c615f4b5a1063e0b645` | 90 CKB | Pass. queued as channel_low; channels 1 → 2 (145 s) |
| 2 | `0xa0bcfcd3fb89d72d90f4ff0026e3da7a35e0de3764eb51954873ae042b74f8a3` | `0x9257bc77ab6ed71dbad0ef3e7cdc27efed8cadf0f00ddf4c6d3265d47f9b69fc` | 90 CKB | Pass. queued as channel_low; channels 2 → 3 (98 s) |
| 3 | `0xc81151548c0e36046ec99aff60c5c46d1a6c374a0214ac7e5e6d7989c047e95e` | `0xe9d61dd7f69168080f5de325764677944a05c2dc8e35c6876dffcfe105e6d9b1` | 90 CKB | Pass. queued as channel_low; channels 3 → 4 (65 s) |

Channel opened on testnet: [`0xb33fc47f…310d17`](https://testnet.explorer.nervos.org/transaction/0xb33fc47ff584f265877e610a9d732fce7f4fd395951fafc5e6cbd5a32e310d17), [`0xeb68a887…0ccf05`](https://testnet.explorer.nervos.org/transaction/0xeb68a887d78fb5592183057346d7e20fb6d6420e4b5dee9bc2d6df40230ccf05), [`0xab66ae2d…d4813c`](https://testnet.explorer.nervos.org/transaction/0xab66ae2d1f535ac9a2f52c505413b665e2ce59c6179c398ee68a942f10d4813c), [`0xe7c226e2…1069e5`](https://testnet.explorer.nervos.org/transaction/0xe7c226e2612fd7a3e71e088339b2675c0b33947eb1bad0a948a0e16d951069e5)

## 6. The sale invoice expires before it's paid

Script: `node failure-lab.ts invoice-expired`

Expected: No sale, no payout, and a late payment is refused.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x205fe2bf8cf21cc6b2a6cda8bc3efb41cc0ecaeb9ee55b9b74d26a6e31e54605` | none | 0 CKB | Pass. late payment refused by the node (13 s) |
| 2 | `0xf1c9c7cb33f8d5349d5d74904a1ac340fad60c3cd335ae3eb34fadc9e776d777` | none | 0 CKB | Pass. late payment refused by the node (13 s) |
| 3 | `0xbc4d39343a673ce5edba2b21d2ab084f4640848266463467d2d507d1b8d08fc8` | none | 0 CKB | Pass. late payment refused by the node (13 s) |

Channel opened on testnet: [`0x3f7f7838…743f7a`](https://testnet.explorer.nervos.org/transaction/0x3f7f78389994d9023b0ba7b678968a1edf21044539d1c591606b16ce3c743f7a)

## 7. Extra: the service crashes after sending, before saving the payment hash

Script: `node failure-lab.ts crash-after-send`

Expected: After a restart the payment is found in list_payments, not sent again.

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
| 1 | `0x1db9e6cdcf742577f6d28f4eeb15669575f0c85d4a72dc3797c58813c319ebad` | `0x75b8b73dad2b92c19041d4fa7614960c072cfd3560aa3190bc533c60131d355b` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |
| 2 | `0xd7096b12dbe4efebbef7833afff8c11d6bae5aeb56c1884379bb1cea963a6877` | `0xdd7098ed19975a73ac210ec8e30671f54f0f243087226ba40f38fbb41f29f741` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |
| 3 | `0xb0d542d081bd4b603f9366a898c7d4c36baeb9e6eaaab171245f118756c25558` | `0xc8192aa1b9cc6967a5eda6bf25c0bd30df041eef271feb816691de24c03f63b5` | 2.5 CKB | Pass. crashed with 1 payment on the node (16 s) |

Channel opened on testnet: [`0x2d0e7505…5fea77`](https://testnet.explorer.nervos.org/transaction/0x2d0e7505b6aa491add935f078ff9bab147a4bf475ab4b4ae962f40f8e65fea77)
