# Field pilot research plan

> Copied word for word from section 4 of the [approved proposal](https://talk.nervos.org/t/11218/1), as it stood on 24 December 2026. If the forum post changes, update this file.

**Pre-registered hypotheses.** Posted on this thread before week 1. Anyone may add a failure scenario, and I commit to running what is added.

| # | Hypothesis | Pass if | If it fails, the report publishes |
| --- | --- | --- | --- |
| H1 | Payouts are exactly-once | 0 double payouts and 0 missed payouts across 6 failure scenarios × 3 runs, and across the whole pilot | Which scenario broke it, how many payouts were affected, and the fix |
| H2 | Offline promoters still get paid | ≥ 90% of queued payouts delivered within 24 h of the promoter's node coming back online | Delivery times, and whether the hosted-node fallback was needed |
| H3 | It fits a real counter | Median time to log a referred sale < 30 s; ≥ 2 of 3 shops still logging in week 2 | Times, drop-off point, and what owners said |
| H4 | Recorded, automatic payouts get promoters referring | ≥ 20 referred sales in 14 days and ≥ 6 of 10 promoters with at least 1 sale | Real counts. If promoters don't refer, the report says a notebook and a transfer are enough |

**Decision rule:** if H1–H4 pass, I'll keep building and look at mainnet once a stable-value route exists. If H4 fails, I'll report it as a negative result and stop.

**What this pilot does not claim.** Pilot payments are testnet CKB mirroring real cash sales. The pilot measures reliability, attribution and fit with a real shop's routine. It makes no claim about demand for real-money payouts.

## Research plan

I go into the pilot with written questions, a fixed set of steps and a fixed data plan, all published in `research/` before the pilot starts (end of week 4). Everything below can still be sharpened by the committee before then.

**Research questions.** Each one says what data answers it and what it decides for the next iteration.

| # | Question | Data that answers it | What it decides next |
| --- | --- | --- | --- |
| RQ1 | What steps does a promoter actually take to bring in a customer, and which channel produces logged sales: in person, WhatsApp status, or group chats? | Channel picked at the counter for each sale; QR scans and link opens per channel; promoter interviews | Which sharing tools the promoter page should build in, such as a WhatsApp share button |
| RQ2 | Where do shop owners get stuck setting up and using ShareCut? | Onboarding time per shop; every step where I had to help (field notes); counter logging times | What to remove or automate in onboarding and at the counter |
| RQ3 | Do promoters understand and trust the automatic payout, and do they check the receipts page? | Receipts page views per promoter (hashed); questions logged; interviews | Whether the receipts page matters, or a simple payout notification is enough |
| RQ4 | Does a 5% cut per sale change how often promoters refer? | Referrals per promoter per day, week 1 vs week 2; interviews | The payout rate and model for the next version (H4) |
| RQ5 | How often is a promoter's browser node offline when a payout is due, and does the queue cover it? | Payout queue delay; hosted-node fallback count | Browser node or hosted node as the default for promoters (H2) |
| RQ6 | Would owners keep using it, and what would they need before using it with real money? | Exit interviews | Whether a mainnet version is worth building, and its first features |

**Ground-level outreach: my steps as the person recruiting shops**

1. Shortlist 6 shops within walking distance of UNILAG (provisions, food, printing, phone accessories) to sign 3, plus 1 backup.
2. First visit, 10 minutes: explain with a one-page printed sheet in plain words ("test version, no real money"). Ask 5 screening questions: how they get customers now, whether they reward referrals, whether there's a smartphone at the counter, whether they can give 14 days, and consent to anonymised logs.
3. Setup visit, 30 minutes: open the counter page on the owner's phone, practise 3 test sales together, place the QR stand. The owner picks 3–4 promoters (regular customers, staff or students).
4. Promoter briefing, 15 minutes each: open the promoter page, hand over the QR card, and make one test payout so they see it arrive.
5. Days 1–3: visit or call each shop daily and record every question or problem in the issues log.
6. Days 4–14: check in every 2 days, export the daily log, and post mid-pilot numbers after day 7.
7. Days 14–16: run the exit interviews and send the airtime thank-you.

**What a promoter does, step by step:** share the QR or link (in person, WhatsApp status or a group) → the customer comes to the shop and buys → the owner scans the promoter's QR and picks the channel → the payout arrives on the promoter page → the promoter can check it on the receipts page. Each step leaves a record in the log, so the report can show where the chain breaks.

**Data collection plan**

| Data | Source | When | Format |
| --- | --- | --- | --- |
| Every sale and payout: amount, hashed promoter ID, timestamps, payment hashes, queue delay | Automatic log | Continuous | Append-only JSON, exported daily |
| Time to log a sale at the counter | Counter page | Each sale | Field in the log |
| Referral channel: in person, WhatsApp status, group chat or other | One tap on the counter page | Each sale | Field in the log |
| QR scans and promoter link opens | Server log | Continuous | Append-only JSON |
| Onboarding time and every step I had to help with | My observation checklist | Each setup visit | `field-notes.csv` |
| Questions and problems from owners and promoters | Issues log | Daily | `issues.csv`: date, shop, role, problem, resolved or not |
| Exit interviews | Fixed guide: 8 questions for owners, 8 for promoters | Days 14–16 | `interviews.csv`: one row per answer, with consent |

All of it lives in `pilot-data/`. One script builds the summary tables (per shop, per promoter, per day) from the logs, so every number in the report can be rebuilt.

**Interview guides (core questions)**

- **Owners:** What did you do differently because of ShareCut? When did you skip logging a referred sale, and why? Which promoter brought the most customers, and how? What confused you? Would you keep using it next month, and why? What would you need before using it with real money? What would a referral be worth to you per sale?
- **Promoters:** Walk me through the last customer you brought, step by step. Where did you share your QR? Did you check your payouts? Did the automatic payout change how often you referred? What stopped you from referring more? Do you trust the payout record? Would you continue with real money? What should change?

**From raw feedback to findings.** Interview answers, field notes and issues are tagged with a fixed codebook (for example: confusing, speed, trust, incentive, real-money ask), plus new tags where needed. The report doesn't list raw comments. It states 5–8 findings in this format:

| # | Finding | Evidence | Change in the next iteration | Priority |
| --- | --- | --- | --- | --- |
| Example of the format, not a result | Owners skip logging during busy hours | 2 of 3 owners said so; 30% of sales logged more than 5 minutes late | Add a "log later" button that keeps the sale time | High |

Each finding is backed by at least two sources (log data plus interviews or field notes), or is marked "single source". Raw notes are published separately in `pilot-data/`.

**How AI is used.** I used an AI assistant to help structure this plan: the research questions, outreach steps, data plan and interview guides. I reviewed and edited every item. After the pilot, AI does a first-pass grouping of interview notes into themes, then I check each theme against the raw notes and correct it. The AI drafts and my final versions are both in `research/`, so the changes are visible.
