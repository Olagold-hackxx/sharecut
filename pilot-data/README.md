# Pilot data

Filled in by hand during the pilot. The files hold only their headers until then.

| File | One row per | Columns to take care with |
| --- | --- | --- |
| `field-notes.csv` | visit or onboarding | `event`: `onboarding`, `test_payout` or `visit`. `minutes`: a number. `help_needed`: `yes` or `no` |
| `issues.csv` | question or problem heard that day | `category`: one short word, the same one each time |
| `interviews.csv` | answer | `question`: number from the [guide](../research/interview-guides.md). `consent`: only rows with `yes` are counted. `theme`: the code you give the answer afterwards |

**This folder is public.** `role` is `owner`, `staff` or `promoter`. For `person`, use the promoter's public ID (shown on their page and in the logs) or something like `owner-1`. Never write names, phone numbers or exact addresses, and leave out quotes that identify someone.

Wrap any text that contains a comma in double quotes.

Rebuild every table in the final report:

```bash
node pilot-data/summary.ts
```

It reads `pilot-logs/*.jsonl` and these three files, and writes `pilot-data/summary.md`. It needs Node 22.18 or newer and nothing else. Sales from the demo shop and from shops whose ID starts with `test` are left out.
