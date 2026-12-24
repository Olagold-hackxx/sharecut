# Field pilot plan (AI draft)

> Drafted by AI from the project brief. Not yet edited or approved by a person.

**Where and when:** 14 days in weeks 5 and 6, in 3 shops near UNILAG, with 10 promoters (3 or 4 per shop).

**What happens:** customers pay the shop as usual, by cash or transfer. The shop scans the promoter's QR and types the amount. A testnet invoice mirrors the sale, and the service pays the promoter's 5% cut in test CKB. No real money moves through ShareCut, and everyone is told so before they join.

## Hypotheses, fixed before the pilot

| | Tests | Passes if | Measured from |
| --- | --- | --- | --- |
| H1 | Exactly-once payouts | 0 double and 0 missed payouts over the 18 failure-lab runs and the whole pilot | `FAILURE_LAB.md`, `sale_paid` and `payout_sent` events, `sharecut audit` |
| H2 | Offline promoters | At least 90% of queued payouts arrive within 24 hours of the promoter's node coming back online | First `node_online` after a payout was queued as `promoter_offline`, to its `payout_sent` |
| H3 | Counter fit | Median time to log a sale is under 30 seconds, and at least 2 of 3 shops still log sales in week 2 | `time_to_log_ms`; shops with a sale on days 8 to 14 |
| H4 | Referrals | At least 20 referred sales in 14 days, and at least 6 of 10 promoters with a sale | `sale_logged` events from pilot shops |

**Decision rule:** if all four pass, the project continues, and looks at mainnet only once there is a stable-value route. If H4 fails, that is reported as a negative result and the project stops.

`node pilot-data/summary.ts` computes all four, so the numbers can be checked by anyone.

## Research questions

| | Question | Evidence |
| --- | --- | --- |
| RQ1 | Which steps and channels (in person, WhatsApp status, group chats) produce logged sales? | Link opens, scans and sales by channel; promoter interviews |
| RQ2 | Where do owners get stuck in setup and daily use? | Onboarding time and help needed; daily issues; owner interviews |
| RQ3 | Do promoters understand and trust automatic payouts, and do they check receipts? | Promoter interviews |
| RQ4 | Does the 5% cut change how often promoters refer? | Sales per promoter over time; promoter interviews |
| RQ5 | How often is a promoter's node offline when a payout is due, and does the queue cover it? | `payout_queued` reasons and queue delay |
| RQ6 | Would owners keep using it, and what would they need before using real money? | Week 2 use; owner interviews |

## Limits to state in the report

- Test CKB has no value. RQ4 can show interest in a cut, not the effect of real earnings.
- 3 shops and 10 promoters near one campus is a small, hand-picked sample.
- Visits from the builder remind shops to log. Compare days with and without a visit.
- A sale the shop forgets to log is invisible. Ask about it at every visit.
- Time to log starts at the scan, or when the owner starts typing a code by hand. It leaves out the time to find the page.

## Steps

1. **Before week 5:** shortlist 6 shops. Screen for: open every day, an owner or staff member with a smartphone and data, and customers who come through friends. Sign 3 and name 1 backup.
2. **Setup visit:** place the QR stand, open the counter page on the shop's phone, and log one practice sale. Record minutes and help needed.
3. **Promoters:** brief each one, get them to "Ready" on their own phone, and send one test payout. Offer the hosted account to anyone whose phone can't keep the page open.
4. **During the pilot:** visit daily on days 1 to 3, then every 2 days. Write down every question and problem the same day.
5. **Days 14 to 16:** exit interviews, with consent.
6. **If recruitment falls short:** aim for 4 shops and 12 promoters, and report the real counts.

## Turning notes into findings

Give each interview answer and issue one short theme. Group the themes, and keep a finding only if at least two independent people or one log measure support it. The report has 5 to 8 findings, each with its evidence and a next step. Questions the data can't answer are reported as inconclusive, with the reason.

## Consent and privacy

Say what is recorded, that it is published without names, and that they can stop at any time. Record a clear yes before the first question. Public files use hashed IDs only, with no names, phone numbers or addresses.
