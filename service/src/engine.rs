//! Watches invoices and pays promoters exactly once per sale.
//!
//! Three rules carry the guarantee:
//! 1. A payout row is keyed by the sale's payment hash, so a repeated `Paid` cannot add one.
//! 2. The intent to send is committed before `send_payment` is called.
//! 3. Before every send, the node is searched for a payment already carrying this sale's hash.
//!    If any earlier outcome is unknown, or the search fails, nothing is sent.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use serde_json::json;
use tracing::{debug, info, warn};

use crate::ckb::CkbClient;
use crate::config::Config;
use crate::db::{Db, Payout, now_ms};
use crate::fiber::{Channel, Fiber, InvoiceStatus, PaymentStatus, RpcError, RpcResult};

/// Failure-lab switches, set through SHARECUT_FAULT. Unset in normal use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    None,
    /// Handle every `Paid` twice.
    DuplicatePaid,
    /// Die after the payout record is written, before the payment is sent.
    CrashBeforeSend,
    /// Die after the node accepted the payment, before its hash is stored.
    CrashAfterSend,
}

impl Fault {
    pub fn from_env() -> Result<Self> {
        Ok(match std::env::var("SHARECUT_FAULT").as_deref() {
            Err(_) | Ok("") => Fault::None,
            Ok("duplicate-paid") => Fault::DuplicatePaid,
            Ok("crash-before-send") => Fault::CrashBeforeSend,
            Ok("crash-after-send") => Fault::CrashAfterSend,
            Ok(other) => anyhow::bail!("unknown SHARECUT_FAULT {other}"),
        })
    }
}

pub struct Engine {
    pub cfg: Config,
    pub db: Db,
    pub shop: Fiber,
    pub hosted: Fiber,
    pub ckb: CkbClient,
    pub shop_pubkey: String,
    pub hosted_pubkey: String,
    pub fault: Fault,
}

/// What the node knows about earlier attempts at one payout.
enum Earlier {
    Sent(String),
    InFlight(String),
    /// Every earlier attempt is finally dead, or there never was one.
    Clear {
        last_error: Option<String>,
    },
}

/// Who the shop node can pay right now.
pub struct Reach {
    peers: HashSet<String>,
    channels: HashMap<String, Vec<Channel>>,
}

impl Reach {
    pub async fn load(shop: &Fiber) -> RpcResult<Self> {
        let peers = shop.peers().await?.into_iter().collect();
        let mut channels: HashMap<String, Vec<Channel>> = HashMap::new();
        for c in shop.channels().await? {
            channels.entry(c.pubkey.clone()).or_default().push(c);
        }
        Ok(Self { peers, channels })
    }
    pub fn online(&self, pubkey: &str) -> bool {
        self.peers.contains(pubkey)
    }
    pub fn channels(&self, pubkey: &str) -> &[Channel] {
        self.channels.get(pubkey).map(Vec::as_slice).unwrap_or(&[])
    }
    /// The most a single payment to this peer can carry, if any channel is ready.
    pub fn sendable(&self, pubkey: &str) -> Option<u128> {
        self.channels(pubkey).iter().filter(|c| c.is_ready() && c.enabled).map(Channel::sendable).max()
    }
    fn blocker(&self, pubkey: &str, amount: u128) -> Option<&'static str> {
        if !self.online(pubkey) {
            return Some("promoter_offline");
        }
        match self.sendable(pubkey) {
            None => Some("no_channel"),
            Some(s) if s < amount => Some("channel_low"),
            Some(_) => None,
        }
    }
}

impl Engine {
    pub async fn run(self: Arc<Self>) {
        let mut tick = tokio::time::interval(Duration::from_millis(self.cfg.timing.poll_ms));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if let Err(e) = self.watch_sales().await {
                warn!("watching sales: {e:#}");
            }
            if let Err(e) = self.run_payouts().await {
                warn!("payouts: {e:#}");
            }
        }
    }

    // --- step 3 and 4 of the pipeline: watch, record ---

    pub async fn watch_sales(&self) -> Result<()> {
        for sale in self.db.open_sales()? {
            if sale.mirror_due {
                self.pay_mirror(&sale.payment_hash, &sale.invoice).await?;
            }
            match self.shop.invoice_status(&sale.payment_hash).await {
                Ok(InvoiceStatus::Paid) => self.on_paid(&sale.payment_hash)?,
                Ok(InvoiceStatus::Expired | InvoiceStatus::Cancelled) if sale.status == "open" => self.db.record_expired(&sale.payment_hash)?,
                Ok(_) => {}
                Err(RpcError::Node(m)) => warn!(sale = sale.payment_hash, "get_invoice: {m}"),
                // The node is down; every other sale would fail the same way.
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    fn on_paid(&self, sale: &str) -> Result<()> {
        if self.db.record_paid(sale)? {
            info!(sale, "sale paid, payout queued");
        }
        if self.fault == Fault::DuplicatePaid {
            let again = self.db.record_paid(sale)?;
            info!(sale, again, "fault: handled Paid a second time");
        }
        Ok(())
    }

    /// Pays a sale's invoice from the hosted node. FNN keys invoice payments by hash and
    /// rejects a repeat, so asking again is harmless.
    async fn pay_mirror(&self, sale: &str, invoice: &str) -> Result<()> {
        self.db.defer_mirror(sale, now_ms() + 5_000)?;
        match self.hosted.pay_invoice(invoice).await {
            Ok(_) => {}
            Err(RpcError::Node(m)) if m.contains("already exists") => {}
            Err(e) => warn!(sale, "mirror payment will be retried: {e}"),
        }
        Ok(())
    }

    // --- steps 5 and 6: send, confirm ---

    pub async fn run_payouts(&self) -> Result<()> {
        let due = self.db.due_payouts()?;
        if due.is_empty() {
            return Ok(());
        }
        let reach = Reach::load(&self.shop).await?;
        for p in due {
            self.step(&p, &reach).await?;
        }
        Ok(())
    }

    async fn step(&self, p: &Payout, reach: &Reach) -> Result<()> {
        let sale = p.sale_hash.as_str();
        let now = now_ms();

        // A send with no recorded outcome: give the node time to have stored it, or a
        // search right now could miss a payment it is still accepting.
        if let Some(since) = p.sending_since {
            let settled = since + self.cfg.timing.resolve_grace_ms as i64;
            if now < settled {
                return self.db.defer(sale, settled, "checking_last_attempt");
            }
        }

        let last_error = match self.earlier(p).await {
            Ok(Earlier::Sent(hash)) => {
                info!(sale, payout = hash, "payout sent");
                return self.db.mark_sent(sale, &hash);
            }
            Ok(Earlier::InFlight(hash)) => return self.db.track(sale, &hash, now + self.cfg.timing.poll_ms as i64),
            Ok(Earlier::Clear { last_error }) => last_error,
            Err(e) => {
                warn!(sale, "cannot check earlier attempts, not sending: {e}");
                return self.db.defer(sale, self.backoff(p), "node_unreachable");
            }
        };

        // An attempt we were following has died: record it, then come back after a pause.
        if p.payout_hash.is_some() || p.sending_since.is_some() {
            let why = last_error.unwrap_or_else(|| "the last attempt never reached the node".into());
            warn!(sale, "payout attempt failed: {why}");
            return self.db.attempt_failed(sale, self.backoff(p), &why);
        }

        let Some(promoter) = self.db.promoter(&p.promoter_id)? else {
            return self.db.defer(sale, self.backoff(p), "unknown_promoter");
        };
        let target = if promoter.mode == "hosted" { &self.hosted_pubkey } else { &promoter.pubkey };
        if let Some(reason) = reach.blocker(target, p.amount) {
            return self.db.defer(sale, self.backoff(p), reason);
        }

        self.db.begin_attempt(sale)?;
        if self.fault == Fault::CrashBeforeSend {
            warn!(sale, "fault: crashing before send");
            std::process::abort();
        }
        let sent = self.shop.keysend(target, p.amount, sale).await;
        if self.fault == Fault::CrashAfterSend {
            warn!(sale, ?sent, "fault: crashing after send");
            std::process::abort();
        }
        match sent {
            Ok(payment) => {
                debug!(sale, payout = payment.payment_hash, "payment accepted by node");
                self.db.track(sale, &payment.payment_hash, now_ms())
            }
            // Both of these prove that nothing is in flight. The next attempt searches anyway.
            Err(RpcError::NotSent(m) | RpcError::Node(m)) => {
                warn!(sale, "payout attempt failed: {m}");
                self.db.attempt_failed(sale, self.backoff(p), &m)
            }
            // `sending_since` stays set, so the next step waits and then searches.
            Err(RpcError::Unknown(m)) => {
                warn!(sale, "outcome unknown, will check before retrying: {m}");
                self.db.defer(sale, now_ms() + self.cfg.timing.resolve_grace_ms as i64, "checking_last_attempt")
            }
        }
    }

    /// Finds out what became of every earlier attempt. An error means "unknown".
    async fn earlier(&self, p: &Payout) -> RpcResult<Earlier> {
        // The common case: following one known payment.
        if let Some(hash) = &p.payout_hash
            && let Some(pay) = self.shop.payment(hash).await?
        {
            match pay.status {
                PaymentStatus::Success => return Ok(Earlier::Sent(hash.clone())),
                PaymentStatus::Created | PaymentStatus::Inflight => return Ok(Earlier::InFlight(hash.clone())),
                PaymentStatus::Failed => {}
            }
        }
        let mut in_flight = None;
        let mut last_error = None;
        for found in self.shop.all_payments().await?.iter().filter(|x| x.sale_hash() == Some(p.sale_hash.as_str())) {
            // list_payments can say Failed too early, so ask get_payment about each one.
            let pay = self
                .shop
                .payment(&found.payment_hash)
                .await?
                .ok_or_else(|| RpcError::Unknown(format!("payment {} was listed but not found", found.payment_hash)))?;
            match pay.status {
                PaymentStatus::Success => return Ok(Earlier::Sent(pay.payment_hash)),
                PaymentStatus::Created | PaymentStatus::Inflight => in_flight = Some(pay.payment_hash),
                PaymentStatus::Failed => last_error = pay.failed_error,
            }
        }
        Ok(match in_flight {
            Some(hash) => Earlier::InFlight(hash),
            None => Earlier::Clear { last_error },
        })
    }

    fn backoff(&self, p: &Payout) -> i64 {
        let t = &self.cfg.timing;
        now_ms() + (t.backoff_min_ms.saturating_mul(1 << p.waits.min(20))).min(t.backoff_max_ms) as i64
    }

    /// Compares the database with every payment the shop node made. This is the H1 check.
    pub async fn audit(&self) -> Result<serde_json::Value> {
        let mut ok: HashMap<String, Vec<String>> = HashMap::new();
        for p in self.shop.all_payments().await? {
            if p.status == PaymentStatus::Success
                && let Some(sale) = p.sale_hash()
            {
                ok.entry(sale.to_string()).or_default().push(p.payment_hash.clone());
            }
        }
        let paid = self.db.paid_sales()?;
        let double: Vec<_> = ok.iter().filter(|(_, v)| v.len() > 1).map(|(s, v)| json!({"sale": s, "payouts": v})).collect();
        let missed: Vec<_> = paid.iter().filter(|(s, st)| st.as_deref() == Some("sent") && !ok.contains_key(s)).map(|(s, _)| s).collect();
        let queued = paid.iter().filter(|(_, st)| st.as_deref() != Some("sent")).count();
        Ok(json!({
            "paid_sales": paid.len(), "paid_out_once": ok.values().filter(|v| v.len() == 1).count(),
            "double_payouts": double, "marked_sent_but_not_on_node": missed, "still_queued": queued,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::NewSale;
    use axum::{Json, Router, extract::State, routing::post};
    use serde_json::Value;
    use std::sync::Mutex;

    /// What the fake node does with the next send_payment.
    #[derive(Clone, Copy, PartialEq)]
    enum Send {
        Succeed,
        /// Accepts and completes the payment, but the caller never gets the answer.
        SucceedButHang,
        Fail,
        StayInFlight,
    }

    struct Fake {
        next: Send,
        invoice: &'static str,
        online: bool,
        balance: u128,
        list_broken: bool,
        /// get_payment's view and list_payments' view can differ.
        payments: Vec<(String, String, &'static str, &'static str)>,
        sends: usize,
    }
    type Node = Arc<Mutex<Fake>>;

    async fn fake_rpc(State(node): State<Node>, Json(req): Json<Value>) -> Json<Value> {
        let p = &req["params"][0];
        let hang;
        let reply = {
            let mut n = node.lock().unwrap();
            hang = req["method"] == "send_payment" && n.next == Send::SucceedButHang;
            let show = |x: &(String, String, &str, &str), status: &str| json!({"payment_hash": x.0, "status": status, "custom_records": {"0x1": x.1}});
            match req["method"].as_str().unwrap() {
                "get_invoice" => json!({"result": {"status": n.invoice}}),
                "list_peers" => json!({"result": {"peers": if n.online { json!([{"pubkey": "02aa"}]) } else { json!([]) }}}),
                "list_channels" => json!({"result": {"channels": [{
                    "channel_id": "0x1", "pubkey": "02aa", "state": {"state_name": "ChannelReady"},
                    "local_balance": format!("{:#x}", n.balance), "created_at": "0x1", "enabled": true}]}}),
                "send_payment" => {
                    n.sends += 1;
                    let status = match n.next {
                        Send::Succeed | Send::SucceedButHang => "Success",
                        Send::Fail => "Failed",
                        Send::StayInFlight => "Inflight",
                    };
                    let row = (format!("0xpay{}", n.sends), p["custom_records"]["0x1"].as_str().unwrap().to_string(), status, status);
                    let v = json!({"result": show(&row, "Created")});
                    n.payments.push(row);
                    v
                }
                "get_payment" => match n.payments.iter().find(|x| p["payment_hash"] == x.0) {
                    Some(x) => json!({"result": show(x, x.2)}),
                    None => json!({"error": {"message": "Payment session not found"}}),
                },
                "list_payments" if n.list_broken => json!({"error": {"message": "boom"}}),
                "list_payments" => {
                    let limit = crate::fiber::parse_hex(p["limit"].as_str().unwrap()) as usize;
                    let from = p["after"].as_str().map_or(0, |a| n.payments.iter().position(|x| x.0 == a).unwrap() + 1);
                    let page: Vec<_> = n.payments[from..].iter().take(limit).collect();
                    json!({"result": {"payments": page.iter().map(|x| show(x, x.3)).collect::<Vec<_>>(), "last_cursor": page.last().map(|x| &x.0)}})
                }
                m => panic!("unexpected {m}"),
            }
        };
        if hang {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        Json(reply)
    }

    async fn setup() -> (Engine, Node) {
        let node: Node =
            Arc::new(Mutex::new(Fake { next: Send::Succeed, invoice: "Paid", online: true, balance: 1 << 50, list_broken: false, payments: vec![], sends: 0 }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/", post(fake_rpc)).with_state(node.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let cfg: Config = toml::from_str(&format!(
            r#"network = "testnet"
            db = "x"
            shop_node = {{ rpc_url = "{url}", browser_addr = "", local_addr = "" }}
            hosted_node = {{ rpc_url = "{url}" }}
            ckb = {{ rpc_url = "{url}", grant_key_path = "x" }}
            timing = {{ poll_ms = 1, rpc_timeout_ms = 60, backoff_min_ms = 1, backoff_max_ms = 5, resolve_grace_ms = 120 }}"#
        ))
        .unwrap();
        let fiber = Fiber::new(&url, Duration::from_millis(cfg.timing.rpc_timeout_ms));
        let db = Db::memory();
        let (promoter, _) = db.add_promoter("demo", "Ada", "02aa", "0x00", None).unwrap().unwrap();
        db.add_sale(&NewSale {
            payment_hash: "0xsale".into(),
            client_ref: "r1".into(),
            shop_id: "demo".into(),
            promoter_id: promoter,
            kind: "demo",
            naira: 5000,
            amount: 5_000_000_000,
            payout_amount: 250_000_000,
            invoice: "fibt1".into(),
            channel: "in_person".into(),
            log_ms: None,
            mirror: false,
            device: None,
        })
        .unwrap();
        let engine = Engine {
            ckb: CkbClient::new(&cfg.ckb),
            cfg,
            db,
            shop: fiber.clone(),
            hosted: fiber,
            shop_pubkey: "02ff".into(),
            hosted_pubkey: "02bb".into(),
            fault: Fault::None,
        };
        (engine, node)
    }

    async fn ticks(e: &Engine, ms: u64) {
        let end = now_ms() + ms as i64;
        while now_ms() < end {
            let _ = e.watch_sales().await;
            let _ = e.run_payouts().await;
            tokio::time::sleep(Duration::from_millis(3)).await;
        }
    }
    fn state(e: &Engine) -> (String, u32) {
        let r = e.db.receipts(&crate::db::ReceiptFilter { limit: 1, ..Default::default() }).unwrap().remove(0);
        (r.payout_status.unwrap_or_default(), r.payout_attempts.unwrap_or(0))
    }

    #[tokio::test]
    async fn pays_once_even_when_paid_arrives_twice() {
        let (mut e, node) = setup().await;
        e.fault = Fault::DuplicatePaid;
        ticks(&e, 60).await;
        assert!(!e.db.record_paid("0xsale").unwrap());
        ticks(&e, 60).await;
        assert_eq!(state(&e), ("sent".into(), 1));
        assert_eq!(node.lock().unwrap().sends, 1);
    }

    #[tokio::test]
    async fn a_lost_reply_is_looked_up_not_resent() {
        let (e, node) = setup().await;
        node.lock().unwrap().next = Send::SucceedButHang;
        ticks(&e, 500).await;
        assert_eq!(state(&e), ("sent".into(), 1));
        assert_eq!(node.lock().unwrap().sends, 1);
    }

    #[tokio::test]
    async fn a_crash_before_send_is_retried_after_the_grace_period() {
        let (e, node) = setup().await;
        e.db.record_paid("0xsale").unwrap();
        e.db.begin_attempt("0xsale").unwrap(); // and then the process died
        ticks(&e, 60).await;
        assert_eq!(node.lock().unwrap().sends, 0, "must wait out the grace period first");
        ticks(&e, 300).await;
        assert_eq!(state(&e), ("sent".into(), 2));
        assert_eq!(node.lock().unwrap().sends, 1);
    }

    #[tokio::test]
    async fn failed_attempts_retry_until_one_succeeds() {
        let (e, node) = setup().await;
        node.lock().unwrap().next = Send::Fail;
        ticks(&e, 80).await;
        assert_eq!(state(&e).0, "failed");
        assert!(node.lock().unwrap().sends > 1);
        node.lock().unwrap().next = Send::Succeed;
        ticks(&e, 80).await;
        assert_eq!(state(&e).0, "sent");
        let n = node.lock().unwrap();
        assert_eq!(n.payments.iter().filter(|p| p.2 == "Success").count(), 1);
    }

    #[tokio::test]
    async fn an_in_flight_payment_blocks_a_resend_even_if_the_list_says_failed() {
        let (e, node) = setup().await;
        node.lock().unwrap().next = Send::StayInFlight;
        ticks(&e, 40).await;
        node.lock().unwrap().payments[0].3 = "Failed";
        // Forget the hash, as a crash right after the send would.
        e.db.begin_attempt("0xsale").unwrap();
        ticks(&e, 250).await;
        assert_eq!(node.lock().unwrap().sends, 1);
        node.lock().unwrap().payments[0].2 = "Success";
        ticks(&e, 40).await;
        assert_eq!(state(&e).0, "sent");
        assert_eq!(node.lock().unwrap().sends, 1);
    }

    #[tokio::test]
    async fn nothing_is_sent_while_the_node_cannot_be_searched() {
        let (e, node) = setup().await;
        node.lock().unwrap().list_broken = true;
        ticks(&e, 60).await;
        assert_eq!(node.lock().unwrap().sends, 0);
        node.lock().unwrap().list_broken = false;
        ticks(&e, 60).await;
        assert_eq!(state(&e).0, "sent");
    }

    #[tokio::test]
    async fn an_earlier_payout_is_found_beyond_the_first_page() {
        let (e, node) = setup().await;
        {
            let mut n = node.lock().unwrap();
            for i in 0..250 {
                n.payments.push((format!("0xother{i}"), format!("0xs{i}"), "Success", "Success"));
            }
            n.payments.push(("0xmine".into(), "0xsale".into(), "Success", "Success"));
        }
        ticks(&e, 60).await;
        assert_eq!(state(&e).0, "sent");
        assert_eq!(node.lock().unwrap().sends, 0);
    }

    #[tokio::test]
    async fn offline_or_drained_promoters_queue_without_sending() {
        let (e, node) = setup().await;
        node.lock().unwrap().online = false;
        ticks(&e, 30).await;
        assert_eq!(state(&e), ("pending".into(), 0));
        {
            let mut n = node.lock().unwrap();
            n.online = true;
            n.balance = 1;
        }
        ticks(&e, 30).await;
        assert_eq!(state(&e), ("pending".into(), 0));
        node.lock().unwrap().balance = 1 << 50;
        ticks(&e, 60).await;
        assert_eq!(state(&e), ("sent".into(), 1));
    }

    #[tokio::test]
    async fn expired_sales_pay_nothing_unless_they_turn_out_paid() {
        let (e, node) = setup().await;
        node.lock().unwrap().invoice = "Expired";
        ticks(&e, 30).await;
        assert_eq!(state(&e), (String::new(), 0));
        node.lock().unwrap().invoice = "Paid";
        ticks(&e, 60).await;
        assert_eq!(state(&e), ("sent".into(), 1));
    }
}
