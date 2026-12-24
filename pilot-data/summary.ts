// Rebuilds every pilot table from pilot-logs/ and pilot-data/, and checks H1 to H4.
//   node pilot-data/summary.ts [--logs DIR] [--data DIR] [--start YYYY-MM-DD]
// The pilot's first day is the day of the first shop sale, unless --start says otherwise.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;
const { values: args } = parseArgs({ options: { logs: { type: "string" }, data: { type: "string" }, start: { type: "string" } } });
const logs = args.logs ?? join(here, "../pilot-logs");
const data = args.data ?? here;
const DAY = 86_400_000;
const DAYS = 14;

interface Event { id: number; at: string; type: string; [k: string]: any }
type Row = Record<string, string>;

const lagosDay = (at: number) => new Date(at + 3_600_000).toISOString().slice(0, 10);
const time = (e: Event) => Date.parse(e.at);

// A day exported twice must not count twice.
const files = readdirSync(logs).filter((f) => f.endsWith(".jsonl")).sort();
const byId = new Map<number, Event>();
for (const f of files) {
  for (const line of readFileSync(join(logs, f), "utf8").split("\n").filter(Boolean)) {
    const e: Event = JSON.parse(line);
    byId.set(e.id, e);
  }
}
const events = [...byId.values()].sort((a, b) => a.id - b.id);

function csv(name: string): Row[] {
  const file = join(data, name);
  if (!existsSync(file)) return [];
  const rows: string[][] = [[""]];
  let quoted = false;
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  for (let i = 0; i < text.length; i++) {
    const row = rows.at(-1)!;
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') row[row.length - 1] += ch;
      else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push("");
    else if (ch === "\n") rows.push([""]);
    else row[row.length - 1] += ch;
  }
  if (quoted) throw new Error(`${name}: a quote is never closed`);
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0].trim());
  return body.map((r, i) => {
    if (r.length !== head.length) throw new Error(`${name}: row ${i + 2} has ${r.length} columns, expected ${head.length}. Put text with commas in quotes.`);
    return Object.fromEntries(head.map((h, j) => [h.trim(), r[j].trim()]));
  });
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const count = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
const secs = (ms: number | null) => (ms === null ? "no data" : ms < 120_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 2 * 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const share = (n: number, of: number) => (of ? `${n} of ${of} (${Math.round((100 * n) / of)}%)` : "no data");
const table = (head: string[], rows: (string | number)[][]) =>
  rows.length ? [head, head.map(() => "---"), ...rows].map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`).join("\n") : "No data yet.";

// --- pilot sales ---

const logged = events.filter((e) => e.type === "sale_logged" && e.kind === "pilot" && !e.shop.startsWith("test"));
const start = args.start ? Date.parse(`${args.start}T00:00:00+01:00`) : logged.length ? Date.parse(`${lagosDay(time(logged[0]))}T00:00:00+01:00`) : null;
const inPilot = (e: Event) => start !== null && time(e) >= start && time(e) < start + DAYS * DAY;
const sales = logged.filter(inPilot);
const shops = [...new Set(sales.map((s) => s.shop as string))].sort();
const promoters = new Set(sales.map((s) => s.promoter as string));
const has = new Set(sales.map((s) => s.sale_hash as string));
const of = (type: string) => events.filter((e) => e.type === type && has.has(e.sale_hash));

const paidAt = new Map(of("sale_paid").map((e) => [e.sale_hash, time(e)]));
const sentTo = new Map<string, Event[]>();
for (const e of of("payout_sent")) sentTo.set(e.sale_hash, [...(sentTo.get(e.sale_hash) ?? []), e]);
const doubles = [...sentTo.values()].filter((v) => new Set(v.map((e) => e.payout_hash)).size > 1).length;
const missing = [...paidAt.keys()].filter((s) => !sentTo.has(s));

// H2 counts payouts that waited because the promoter was offline, from when they came back.
const saleOf = new Map(sales.map((s) => [s.sale_hash, s]));
const offline = new Map<string, number>();
for (const e of of("payout_queued")) if (e.reason === "promoter_offline" && !offline.has(e.sale_hash)) offline.set(e.sale_hash, time(e));
let returned = 0;
let within = 0;
let tooSoon = 0;
const lastSeen = events.length ? time(events.at(-1)!) : 0;
for (const [sale, queued] of offline) {
  const promoter = saleOf.get(sale)!.promoter;
  const back = events.find((e) => e.type === "node_online" && e.promoter === promoter && time(e) >= queued);
  const sent = sentTo.get(sale)?.[0];
  if (!back && !sent) continue;
  const from = back ? time(back) : queued;
  if (!sent && lastSeen < from + DAY) { tooSoon++; continue; }
  returned++;
  if (sent && time(sent) - from <= DAY) within++;
}

const logTimes = sales.map((s) => s.time_to_log_ms).filter((x): x is number => typeof x === "number");
const week2 = new Set(sales.filter((s) => time(s) >= start! + 7 * DAY).map((s) => s.shop));
const ended = start !== null && files.some((f) => f.slice(0, 10) >= lagosDay(start + (DAYS - 1) * DAY));

const verdict = (known: boolean, pass: boolean) => (!known ? "No data yet" : !ended ? (pass ? "On track" : "Not met yet") : pass ? "**Pass**" : "**Fail**");
const lab = (() => {
  const f = join(here, "../FAILURE_LAB.md");
  return existsSync(f) ? /^\*\*(.+)\*\*$/m.exec(readFileSync(f, "utf8"))?.[1] ?? "not run" : "not run";
})();
const m = median(logTimes);
const hypotheses = [
  ["H1", "0 double and 0 missed payouts", `Pilot: ${doubles} double, ${missing.length} not delivered, ${paidAt.size} paid sales. Lab: ${lab}`, verdict(paidAt.size > 0, !doubles && !missing.length)],
  ["H2", "At least 90% of queued payouts arrive within 24 h of the promoter coming back", `${share(within, returned)}${tooSoon ? `, ${tooSoon} still inside 24 h` : ""}`, verdict(returned > 0, within >= 0.9 * returned)],
  ["H3", "Median time to log under 30 s, and at least 2 of 3 shops still logging in week 2", `Median ${secs(m)}. ${week2.size} shops logged in week 2`, verdict(m !== null, m! < 30_000 && week2.size >= 2)],
  ["H4", "At least 20 referred sales, and at least 6 promoters with a sale", `${sales.length} sales, ${promoters.size} promoters`, verdict(sales.length > 0, sales.length >= 20 && promoters.size >= 6)],
];

// --- links, queue and field work ---

const real = new Set(events.filter((e) => e.type === "promoter_joined" && e.shop !== "demo" && !e.shop.startsWith("test")).map((e) => e.promoter).concat([...promoters]));
const opens = events.filter((e) => e.type === "link_opened" && real.has(e.promoter) && inPilot(e));
const channels = ["in_person", "whatsapp_status", "group_chat", "other"];
const views = events.filter((e) => e.type === "receipts_viewed" && real.has(e.promoter) && inPilot(e));
const hosted = new Set(events.filter((e) => e.type === "promoter_mode" && e.mode === "hosted" && real.has(e.promoter)).map((e) => e.promoter));
const week = (s: Event) => (time(s) < start! + 7 * DAY ? 1 : 2);
const delays = [...sentTo.values()].map((v) => v[0].queue_delay_ms as number);
const notes = csv("field-notes.csv");
const issues = csv("issues.csv");
const answers = csv("interviews.csv").filter((r) => r.consent.toLowerCase() === "yes");
const onboarding = notes.filter((r) => r.event === "onboarding");
const minutes = (role: string) => onboarding.filter((r) => r.role === role && r.minutes !== "" && Number.isFinite(Number(r.minutes))).map((r) => Number(r.minutes));

const out = `# Pilot summary

<!-- Written by pilot-data/summary.ts from pilot-logs/ and pilot-data/. Do not edit by hand. -->

${start === null ? "The pilot has not started: there are no shop sales in the logs." : `Pilot from ${lagosDay(start)} to ${lagosDay(start + (DAYS - 1) * DAY)}. ${files.length} daily logs, ${shops.length} shops.${ended ? "" : " **Still running, or the last logs are missing.**"}`}

## Hypotheses

${table(["", "Target", "Measured", "Result"], hypotheses)}

## Shops (H3, RQ6)

${table(["Shop", "Sales", "Value", "Median time to log", "Days with a sale", "Sales in week 2"], shops.map((shop) => {
  const mine = sales.filter((s) => s.shop === shop);
  return [shop, mine.length, `₦${mine.reduce((n, s) => n + s.naira, 0).toLocaleString("en")}`, secs(median(mine.map((s) => s.time_to_log_ms).filter((x) => typeof x === "number"))), new Set(mine.map((s) => lagosDay(time(s)))).size, mine.filter((s) => time(s) >= start! + 7 * DAY).length];
}))}

## Referral channels (RQ1)

${table(["Channel", "Link opens", "Sales"], sales.length || opens.length ? channels.map((c) => [c.replace("_", " "), opens.filter((e) => e.channel === c).length, sales.filter((e) => e.channel === c).length]) : [])}

QR scans at the counter: ${events.filter((e) => e.type === "qr_scanned" && !e.shop.startsWith("test") && inPilot(e)).length}

## Per promoter (RQ3, RQ4)

${table(["Promoter", "Sales", "Week 1", "Week 2", "Receipts page visits"], count(sales.map((s) => s.promoter)).map(([p, n]) => [p, n, sales.filter((s) => s.promoter === p && week(s) === 1).length, sales.filter((s) => s.promoter === p && week(s) === 2).length, views.filter((e) => e.promoter === p).length]))}

## Per day

${table(["Day", "Sales", "Shops", "Promoters"], [...new Set(sales.map((s) => lagosDay(time(s))))].map((d) => {
  const mine = sales.filter((s) => lagosDay(time(s)) === d);
  return [d, mine.length, new Set(mine.map((s) => s.shop)).size, new Set(mine.map((s) => s.promoter)).size];
}))}

## Payout queue (RQ5)

- Payouts due while the promoter was offline: ${share(offline.size, paidAt.size)}
- Promoters who used the hosted account: ${hosted.size}
- Median wait from sale to payout: ${secs(median(delays))}. Longest: ${secs(delays.length ? delays.reduce((a, b) => Math.max(a, b)) : null)}

${table(["Reason a payout waited", "Times"], count(of("payout_queued").map((e) => e.reason)))}

## Onboarding (RQ2)

${table(["Role", "People", "Median minutes", "Needed help"], ["owner", "staff", "promoter"].filter((r) => onboarding.some((n) => n.role === r)).map((r) => {
  const mine = onboarding.filter((n) => n.role === r);
  return [r, mine.length, median(minutes(r)) ?? "no data", mine.filter((n) => n.help_needed.toLowerCase() === "yes").length];
}))}

## Issues (RQ2)

${table(["Tag", "Reports", "Resolved"], count(issues.map((r) => r.tag || "untagged")).map(([t, n]) => [t, n, issues.filter((r) => (r.tag || "untagged") === t && r.resolved.toLowerCase() === "yes").length]))}

## Interview themes (RQ3, RQ6)

${table(["Role", "Tag", "Answers"], count(answers.map((r) => `${r.role}\t${r.tag || "untagged"}`)).map(([k, n]) => [...k.split("\t"), n]))}
`;
writeFileSync(join(data, "summary.md"), out);
console.log(out);
