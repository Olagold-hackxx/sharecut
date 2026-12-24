import { said, t, zh } from "./lang";

export interface Receipt {
  sale_hash: string;
  shop: string;
  promoter: string;
  kind: "demo" | "pilot";
  naira: number;
  amount: string;
  payout_amount: string;
  channel: Channel;
  status: "open" | "paid" | "expired";
  created_at: number;
  paid_at: number | null;
  payout_status: "pending" | "sent" | "failed" | null;
  payout_hash: string | null;
  payout_attempts: number | null;
  payout_reason: string | null;
  sent_at: number | null;
}
export type Channel = "in_person" | "whatsapp_status" | "group_chat" | "other";
export interface Totals { sales: number; sent: number; waiting: number; earned_naira: number; average_delay_ms: number }
export interface Config {
  network: "testnet" | "devnet";
  cut_percent: number;
  shannons_per_naira: number;
  max_demo_naira: number;
  shops: { id: string; name: string }[];
  shop_node: { pubkey: string; address: string };
  browser: { node_config?: string; chain_spec?: string };
}
export interface Sale { receipt: Receipt; invoice: string | null }
export interface Card { id: string; name: string; shop_id: string; shop: string }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** A random id kept on this device; the server only ever publishes a salted hash of it. */
function deviceId(): string {
  let id = localStorage.getItem("sharecut.device");
  if (!id) localStorage.setItem("sharecut.device", (id = newRef()));
  return id;
}

export function newRef(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function api<T>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-device": deviceId(), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError(t("No connection. Check your network and try again."), 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(said(data.error ?? "Something went wrong. Please try again."), res.status);
  return data as T;
}

let cfg: Promise<Config> | undefined;
export const config = () => (cfg ??= api<Config>("/api/config"));

export const naira = (n: number) => "₦" + n.toLocaleString("en-NG", { maximumFractionDigits: 2 });
export const cut = (n: number) => (n * 5) / 100;
export const ckb = (shannons: string | bigint) => t("{amount} test CKB", { amount: (Number(shannons) / 1e8).toLocaleString("en-NG", { maximumFractionDigits: 4 }) });

export const CHANNELS: Record<Channel, string> = { in_person: t("In person"), whatsapp_status: t("WhatsApp status"), group_chat: t("Group chat"), other: t("Other") };
export function asChannel(c: string | null): Channel {
  return c && c in CHANNELS ? (c as Channel) : "in_person";
}

/** Reads a promoter code out of a scanned QR, a pasted link, or a typed code. */
export function parseCode(text: string): { id: string; channel: Channel } | null {
  const t = text.trim();
  const m = t.match(/\/r\/([a-z0-9]{8})(?:\?(.*))?$/) ?? t.toLowerCase().match(/^([a-z0-9]{8})$/);
  return m ? { id: m[1], channel: asChannel(new URLSearchParams(m[2] ?? "").get("c")) } : null;
}

/** The link carries its language when it isn't the default, so the customer reads what the promoter reads. */
export const linkFor = (id: string, channel: Channel) => {
  const extra = [channel === "in_person" ? "" : `c=${channel}`, zh ? "" : "lang=en"].filter(Boolean).join("&");
  return `${location.origin}/r/${id}${extra && `?${extra}`}`;
};

export function duration(ms: number): string {
  if (ms < 1000) return t("{n} sec", { n: "<1" });
  if (ms < 60_000) return t("{n} sec", { n: Math.round(ms / 1000) });
  if (ms < 3_600_000) return t("{n} min", { n: Math.round(ms / 60_000) });
  return t("{n} hr", { n: (ms / 3_600_000).toFixed(1) });
}
export const when = (ms: number) =>
  new Date(ms).toLocaleString(zh ? "zh-CN" : "en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });
