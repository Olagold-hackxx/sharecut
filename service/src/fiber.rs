//! Minimal client for the FNN v0.10.1 JSON-RPC methods ShareCut uses.
use std::collections::HashMap;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

/// custom_records key that carries the sale's payment hash.
pub const SALE_HASH_RECORD: &str = "0x1";
const PAGE: u64 = 100;

#[derive(Debug)]
pub enum RpcError {
    /// The request never reached the node.
    NotSent(String),
    /// The request may have been processed: timeout, dropped connection, unreadable reply.
    Unknown(String),
    /// The node answered with an error.
    Node(String),
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcError::NotSent(m) => write!(f, "node unreachable: {m}"),
            RpcError::Unknown(m) => write!(f, "no answer from node: {m}"),
            RpcError::Node(m) => write!(f, "{m}"),
        }
    }
}
impl std::error::Error for RpcError {}

pub type RpcResult<T> = Result<T, RpcError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum PaymentStatus {
    Created,
    Inflight,
    Success,
    Failed,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Payment {
    pub payment_hash: String,
    pub status: PaymentStatus,
    pub failed_error: Option<String>,
    #[serde(default)]
    pub custom_records: Option<HashMap<String, String>>,
}

impl Payment {
    pub fn sale_hash(&self) -> Option<&str> {
        self.custom_records.as_ref()?.get(SALE_HASH_RECORD).map(String::as_str)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum InvoiceStatus {
    Open,
    Cancelled,
    Expired,
    Received,
    Paid,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Channel {
    pub channel_id: String,
    pub pubkey: String,
    pub state: ChannelState,
    pub local_balance: String,
    pub created_at: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChannelState {
    pub state_name: String,
}

impl Channel {
    pub fn is_ready(&self) -> bool {
        self.state.state_name == "ChannelReady"
    }
    pub fn is_closing(&self) -> bool {
        matches!(self.state.state_name.as_str(), "ShuttingDown" | "Closed")
    }
    /// Nothing has been broadcast on-chain yet, so abandoning cannot strand funds.
    pub fn is_abandonable(&self) -> bool {
        matches!(self.state.state_name.as_str(), "NegotiatingFunding" | "CollaboratingFundingTx")
    }
    pub fn sendable(&self) -> u128 {
        parse_hex(&self.local_balance)
    }
    pub fn created_ms(&self) -> i64 {
        parse_hex(&self.created_at) as i64
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct NodeInfo {
    pub version: String,
    pub pubkey: String,
    pub chain_hash: String,
    pub default_funding_lock_script: crate::ckb::Script,
}

pub struct NewInvoice {
    pub address: String,
    pub payment_hash: String,
}

pub fn parse_hex(s: &str) -> u128 {
    u128::from_str_radix(s.trim_start_matches("0x"), 16).unwrap_or(0)
}
pub fn to_hex(n: u128) -> String {
    format!("{n:#x}")
}

#[derive(Clone)]
pub struct Fiber {
    http: reqwest::Client,
    url: String,
}

impl Fiber {
    pub fn new(url: &str, timeout: Duration) -> Self {
        // FNN is always on this machine, so never go through a proxy.
        let http = reqwest::Client::builder().timeout(timeout).no_proxy().build().expect("http client");
        Self { http, url: url.to_string() }
    }

    async fn call<T: DeserializeOwned>(&self, method: &str, params: Value) -> RpcResult<T> {
        #[derive(Deserialize)]
        struct Reply {
            result: Option<Value>,
            error: Option<NodeError>,
        }
        #[derive(Deserialize)]
        struct NodeError {
            message: String,
        }
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": [params]});
        let res = self
            .http
            .post(&self.url)
            .json(&body)
            .send()
            .await
            .map_err(|e| if e.is_connect() { RpcError::NotSent(e.to_string()) } else { RpcError::Unknown(e.to_string()) })?;
        let reply: Reply = res.json().await.map_err(|e| RpcError::Unknown(e.to_string()))?;
        if let Some(e) = reply.error {
            return Err(RpcError::Node(e.message));
        }
        serde_json::from_value(reply.result.unwrap_or(Value::Null)).map_err(|e| RpcError::Unknown(format!("{method}: {e}")))
    }

    pub async fn node_info(&self) -> RpcResult<NodeInfo> {
        // node_info takes no parameters, but FNN ignores extra ones.
        self.call("node_info", Value::Null).await
    }

    pub async fn new_invoice(&self, amount: u128, currency: &str, expiry_s: u64, description: &str) -> RpcResult<NewInvoice> {
        let v: Value = self
            .call("new_invoice", json!({"amount": to_hex(amount), "currency": currency, "expiry": to_hex(expiry_s as u128), "description": description}))
            .await?;
        let field = |p: &str| v.pointer(p).and_then(Value::as_str).map(str::to_string).ok_or_else(|| RpcError::Unknown(format!("new_invoice: no {p}")));
        Ok(NewInvoice { address: field("/invoice_address")?, payment_hash: field("/invoice/data/payment_hash")? })
    }

    pub async fn invoice_status(&self, payment_hash: &str) -> RpcResult<InvoiceStatus> {
        #[derive(Deserialize)]
        struct R {
            status: InvoiceStatus,
        }
        Ok(self.call::<R>("get_invoice", json!({"payment_hash": payment_hash})).await?.status)
    }

    pub async fn keysend(&self, target: &str, amount: u128, sale_hash: &str) -> RpcResult<Payment> {
        self.call(
            "send_payment",
            json!({
                "target_pubkey": target,
                "amount": to_hex(amount),
                "keysend": true,
                "custom_records": {SALE_HASH_RECORD: sale_hash},
            }),
        )
        .await
    }

    pub async fn pay_invoice(&self, invoice: &str) -> RpcResult<Payment> {
        self.call("send_payment", json!({"invoice": invoice})).await
    }

    /// `None` when the node has no such payment.
    ///
    /// Unlike `list_payments`, this reports `Inflight` while a payment it has given up on
    /// still has an unresolved TLC, so only this call may be trusted to say `Failed`.
    pub async fn payment(&self, payment_hash: &str) -> RpcResult<Option<Payment>> {
        match self.call("get_payment", json!({"payment_hash": payment_hash})).await {
            Ok(p) => Ok(Some(p)),
            Err(RpcError::Node(m)) if m.contains("not found") => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Every payment the node has ever sent. Any failed page fails the whole call: a partial
    /// list must never look like proof that a payout was not sent.
    pub async fn all_payments(&self) -> RpcResult<Vec<Payment>> {
        #[derive(Deserialize)]
        struct R {
            payments: Vec<Payment>,
            last_cursor: Option<String>,
        }
        let mut all = Vec::new();
        let mut after: Option<String> = None;
        loop {
            let mut params = json!({"limit": to_hex(PAGE as u128)});
            if let Some(a) = &after {
                params["after"] = json!(a);
            }
            let page: R = self.call("list_payments", params).await?;
            let full = page.payments.len() as u64 >= PAGE;
            all.extend(page.payments);
            if !full {
                return Ok(all);
            }
            if page.last_cursor.is_none() || page.last_cursor == after {
                return Err(RpcError::Unknown("list_payments: cursor did not advance".into()));
            }
            after = page.last_cursor;
        }
    }

    pub async fn peers(&self) -> RpcResult<Vec<String>> {
        #[derive(Deserialize)]
        struct P {
            pubkey: String,
        }
        #[derive(Deserialize)]
        struct R {
            peers: Vec<P>,
        }
        Ok(self.call::<R>("list_peers", Value::Null).await?.peers.into_iter().map(|p| p.pubkey).collect())
    }

    pub async fn connect(&self, address: &str) -> RpcResult<()> {
        self.call::<Value>("connect_peer", json!({"address": address})).await.map(drop)
    }

    pub async fn channels(&self) -> RpcResult<Vec<Channel>> {
        #[derive(Deserialize)]
        struct R {
            channels: Vec<Channel>,
        }
        Ok(self.call::<R>("list_channels", json!({})).await?.channels)
    }

    pub async fn open_channel(&self, pubkey: &str, funding: u128, one_way: bool) -> RpcResult<()> {
        self.call::<Value>("open_channel", json!({"pubkey": pubkey, "funding_amount": to_hex(funding), "public": false, "one_way": one_way})).await.map(drop)
    }

    pub async fn abandon_channel(&self, channel_id: &str) -> RpcResult<()> {
        self.call::<Value>("abandon_channel", json!({"channel_id": channel_id})).await.map(drop)
    }
}
