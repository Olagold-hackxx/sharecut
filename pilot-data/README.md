# Pilot data

Filled in by hand during the pilot. The files hold only their headers until then.

| File | One row per | Columns to take care with |
| --- | --- | --- |
| `field-notes.csv` | visit or onboarding | `event`: `onboarding`, `test_payout` or `visit`. `minutes`: a number. `help_needed`: `yes` or `no` |
| `issues.csv` | question or problem heard that day | `resolved`: `yes` or `no`. `tag`: from the codebook below |
| `interviews.csv` | answer | `question`: its number in the [interview guide](../research/plan.md). `consent`: only rows with `yes` are counted. `tag`: from the codebook, added afterwards |

**Codebook:** `confusing`, `speed`, `trust`, `incentive`, `real-money ask`. Add a tag only when none of these fit.

**This folder is public.** `role` is `owner`, `staff` or `promoter`. For `person`, use the promoter's public ID (shown on their page and in the logs) or something like `owner-1`. Never write names, phone numbers or exact addresses, and leave out quotes that identify someone.

Wrap any text that contains a comma in double quotes.

Rebuild every table in the final report:

```bash
node pilot-data/summary.ts
```

It reads `pilot-logs/*.jsonl` and these three files, and writes `pilot-data/summary.md`. It needs Node 22.18 or newer and nothing else. Sales from the demo shop and from shops whose ID starts with `test` are left out.
