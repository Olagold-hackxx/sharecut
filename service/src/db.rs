//! SQLite storage. Every state change writes its log event in the same transaction, so
//! the published logs can never disagree with the payouts.
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;
use rand::Rng;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS promoters (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL,
  pubkey TEXT NOT NULL UNIQUE,
  lock_args TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL DEFAULT 'browser' CHECK (mode IN ('browser','hosted')),
  online INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'connecting',
  grants INTEGER NOT NULL DEFAULT 0,
  grant_at INTEGER,
  grant_tx TEXT,
  opened_at INTEGER,
  created_at INTEGER NOT NULL
);

-- Invoice mapping: payment_hash -> promoter, amount. Written before the invoice is shown.
CREATE TABLE IF NOT EXISTS sales (
  payment_hash TEXT PRIMARY KEY,
  client_ref TEXT NOT NULL,
  shop_id TEXT NOT NULL REFERENCES shops(id),
  promoter_id TEXT NOT NULL REFERENCES promoters(id),
  kind TEXT NOT NULL CHECK (kind IN ('demo','pilot')),
  naira INTEGER NOT NULL CHECK (naira > 0),
  amount TEXT NOT NULL,
  payout_amount TEXT NOT NULL,
  invoice TEXT NOT NULL,
  channel TEXT NOT NULL,
  log_ms INTEGER,
  mirror INTEGER NOT NULL DEFAULT 0,
  mirror_next_at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','expired')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  UNIQUE (shop_id, client_ref)
);
CREATE INDEX IF NOT EXISTS sales_status ON sales(status, closed_at);
CREATE INDEX IF NOT EXISTS sales_created ON sales(created_at);

-- One row per paid sale. The primary key is what stops a second payout.
CREATE TABLE IF NOT EXISTS payouts (
  sale_hash TEXT PRIMARY KEY REFERENCES sales(payment_hash),
  promoter_id TEXT NOT NULL REFERENCES promoters(id),
  amount TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Set before send_payment is called, cleared once its outcome is known.
  sending_since INTEGER,
  payout_hash TEXT UNIQUE,
  waits INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS payouts_due ON payouts(status, next_at);
CREATE TRIGGER IF NOT EXISTS payouts_sent_is_final BEFORE UPDATE ON payouts WHEN OLD.status = 'sent'
  BEGIN SELECT RAISE(ABORT, 'a sent payout is final'); END;

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
"#;

pub const DEMO_SHOP: &str = "demo";

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

/// Random id without look-alike characters.
pub fn random_id(len: usize) -> String {
    const ABC: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let mut rng = rand::rng();
    (0..len).map(|_| ABC[rng.random_range(0..ABC.len())] as char).collect()
}

#[derive(Debug, Clone)]
pub struct Promoter {
    pub id: String,
    pub shop_id: String,
    pub name: String,
    pub pubkey: String,
    pub lock_args: String,
    pub mode: String,
    pub online: bool,
    pub stage: String,
    pub grants: u32,
    pub grant_at: Option<i64>,
    pub grant_tx: Option<String>,
    pub opened_at: Option<i64>,
}

impl Promoter {
    const COLS: &str = "id, shop_id, name, pubkey, lock_args, mode, online, stage, grants, grant_at, grant_tx, opened_at";
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            shop_id: r.get(1)?,
            name: r.get(2)?,
            pubkey: r.get(3)?,
            lock_args: r.get(4)?,
            mode: r.get(5)?,
            online: r.get(6)?,
            stage: r.get(7)?,
            grants: r.get(8)?,
            grant_at: r.get(9)?,
            grant_tx: r.get(10)?,
            opened_at: r.get(11)?,
        })
    }
}

#[derive(Debug, Clone)]
pub struct NewSale {
    pub payment_hash: String,
    pub client_ref: String,
    pub shop_id: String,
    pub promoter_id: String,
    pub kind: &'static str,
    pub naira: u64,
    pub amount: u128,
    pub payout_amount: u128,
    pub invoice: String,
    pub channel: String,
    pub log_ms: Option<i64>,
    pub mirror: bool,
    pub device: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OpenSale {
    pub payment_hash: String,
    pub invoice: String,
    pub status: String,
    pub mirror_due: bool,
}

#[derive(Debug, Clone)]
pub struct Payout {
    pub sale_hash: String,
    pub promoter_id: String,
    pub amount: u128,
    pub sending_since: Option<i64>,
    pub payout_hash: Option<String>,
    pub waits: u32,
}

/// One sale and its payout, as shown on receipts.
#[derive(Debug, Clone, Serialize)]
pub struct Receipt {
    pub sale_hash: String,
    pub shop: String,
    pub promoter: String,
    pub kind: String,
    pub naira: u64,
    pub amount: String,
    pub payout_amount: String,
    pub channel: String,
    pub status: String,
    pub created_at: i64,
    pub paid_at: Option<i64>,
    pub payout_status: Option<String>,
    pub payout_hash: Option<String>,
    pub payout_attempts: Option<u32>,
    pub payout_reason: Option<String>,
    pub sent_at: Option<i64>,
}

#[derive(Default)]
pub struct ReceiptFilter<'a> {
    pub sale: Option<&'a str>,
    pub promoter: Option<&'a str>,
    pub shop: Option<&'a str>,
    pub before: Option<i64>,
    pub paid_only: bool,
    pub limit: u32,
}

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    salt: String,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::init(Connection::open(path)?)
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // Payout records must survive a power cut, so every commit waits for the disk.
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(SCHEMA)?;
        conn.execute("INSERT OR IGNORE INTO meta VALUES ('salt', ?1)", [random_id(32)])?;
        conn.execute("INSERT OR IGNORE INTO shops VALUES (?1, 'Demo shop', NULL, ?2)", params![DEMO_SHOP, now_ms()])?;
        let salt = conn.query_row("SELECT v FROM meta WHERE k = 'salt'", [], |r| r.get(0))?;
        Ok(Self { conn: Arc::new(Mutex::new(conn)), salt })
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Public stand-in for a promoter or device id.
    pub fn public_id(&self, id: &str) -> String {
        sha256_hex(&format!("{}:{id}", self.salt))[..16].to_string()
    }

    pub fn log(&self, kind: &str, data: Value) -> Result<()> {
        insert_event(&self.lock(), kind, data)
    }

    // --- shops ---

    pub fn add_shop(&self, id: &str, name: &str, key: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO shops VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET name = ?2, key_hash = ?3",
            params![id, name, sha256_hex(key), now_ms()],
        )?;
        Ok(())
    }

    pub fn shops(&self) -> Result<Vec<(String, String)>> {
        let c = self.lock();
        let mut s = c.prepare("SELECT id, name FROM shops ORDER BY created_at, id")?;
        Ok(s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?)
    }

    pub fn shop_by_key(&self, key: &str) -> Result<Option<(String, String)>> {
        Ok(self.lock().query_row("SELECT id, name FROM shops WHERE key_hash = ?1", [sha256_hex(key)], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }

    // --- promoters ---

    /// Returns (id, secret token), or `None` when the node is already registered.
    pub fn add_promoter(&self, shop: &str, name: &str, pubkey: &str, lock_args: &str, device: Option<&str>) -> Result<Option<(String, String)>> {
        let (id, token) = (random_id(8), random_id(40));
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n = tx.execute(
            "INSERT OR IGNORE INTO promoters (id, shop_id, name, pubkey, lock_args, token_hash, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![id, shop, name, pubkey, lock_args, sha256_hex(&token), now_ms()],
        )?;
        if n == 0 {
            return Ok(None);
        }
        insert_event(&tx, "promoter_joined", json!({"promoter": self.public_id(&id), "shop": shop, "device": device.map(|d| self.public_id(d))}))?;
        tx.commit()?;
        Ok(Some((id, token)))
    }

    pub fn promoters_since(&self, at: i64) -> Result<u32> {
        Ok(self.lock().query_row("SELECT count(*) FROM promoters WHERE created_at >= ?1", [at], |r| r.get(0))?)
    }

    fn promoter_where(&self, clause: &str, arg: &str) -> Result<Option<Promoter>> {
        Ok(self.lock().query_row(&format!("SELECT {} FROM promoters WHERE {clause} = ?1", Promoter::COLS), [arg], Promoter::from_row).optional()?)
    }
    pub fn promoter(&self, id: &str) -> Result<Option<Promoter>> {
        self.promoter_where("id", id)
    }
    pub fn promoter_by_token(&self, token: &str) -> Result<Option<Promoter>> {
        self.promoter_where("token_hash", &sha256_hex(token))
    }

    pub fn promoters(&self) -> Result<Vec<Promoter>> {
        let c = self.lock();
        let mut s = c.prepare(&format!("SELECT {} FROM promoters", Promoter::COLS))?;
        Ok(s.query_map([], Promoter::from_row)?.collect::<Result<_, _>>()?)
    }

    /// Records a node coming or going. Coming back makes queued payouts due at once.
    pub fn set_online(&self, p: &Promoter, online: bool) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute("UPDATE promoters SET online = ?2 WHERE id = ?1", params![p.id, online])?;
        if online {
            wake(&tx, &p.id)?;
        }
        insert_event(&tx, if online { "node_online" } else { "node_offline" }, json!({"promoter": self.public_id(&p.id)}))?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_stage(&self, p: &Promoter, stage: &str) -> Result<()> {
        if p.stage == stage {
            return Ok(());
        }
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute("UPDATE promoters SET stage = ?2 WHERE id = ?1", params![p.id, stage])?;
        if stage == "ready" {
            wake(&tx, &p.id)?;
        }
        insert_event(&tx, "promoter_stage", json!({"promoter": self.public_id(&p.id), "stage": stage}))?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_mode(&self, p: &Promoter, mode: &str) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute("UPDATE promoters SET mode = ?2 WHERE id = ?1", params![p.id, mode])?;
        wake(&tx, &p.id)?;
        insert_event(&tx, "promoter_mode", json!({"promoter": self.public_id(&p.id), "mode": mode}))?;
        tx.commit()?;
        Ok(())
    }

    /// Counts a grant before it is sent, so a crash can only under-pay, never drain the wallet.
    pub fn begin_grant(&self, id: &str) -> Result<()> {
        self.lock().execute("UPDATE promoters SET grants = grants + 1, grant_at = ?2, grant_tx = NULL WHERE id = ?1", params![id, now_ms()])?;
        Ok(())
    }
    /// The transfer was rejected, so it should not count against the promoter.
    pub fn undo_grant(&self, id: &str) -> Result<()> {
        self.lock().execute("UPDATE promoters SET grants = grants - 1, grant_at = NULL WHERE id = ?1", [id])?;
        Ok(())
    }
    /// The newest starter grant sent to anyone since `at`.
    pub fn last_grant_tx(&self, at: i64) -> Result<Option<String>> {
        Ok(self
            .lock()
            .query_row("SELECT grant_tx FROM promoters WHERE grant_tx IS NOT NULL AND grant_at > ?1 ORDER BY grant_at DESC LIMIT 1", [at], |r| r.get(0))
            .optional()?)
    }
    pub fn finish_grant(&self, id: &str, tx_hash: &str) -> Result<()> {
        let c = self.lock();
        c.execute("UPDATE promoters SET grant_tx = ?2 WHERE id = ?1", params![id, tx_hash])?;
        insert_event(&c, "starter_grant", json!({"promoter": self.public_id(id), "tx": tx_hash}))
    }
    pub fn mark_opened(&self, id: &str) -> Result<()> {
        self.lock().execute("UPDATE promoters SET opened_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
        Ok(())
    }

    /// Shannons still owed to a promoter.
    pub fn owed(&self, promoter: &str) -> Result<u128> {
        let c = self.lock();
        let mut s = c.prepare_cached("SELECT amount FROM payouts WHERE promoter_id = ?1 AND status != 'sent'")?;
        let rows = s.query_map([promoter], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows.iter().map(|a| a.parse::<u128>().unwrap_or(0)).sum())
    }

    // --- sales ---

    pub fn sale_by_ref(&self, shop: &str, client_ref: &str) -> Result<Option<String>> {
        Ok(self
            .lock()
            .query_row("SELECT payment_hash FROM sales WHERE shop_id = ?1 AND client_ref = ?2", params![shop, client_ref], |r| r.get(0))
            .optional()?)
    }

    /// Stores the invoice mapping. Returns the hash to use: a retried request gets the first
    /// sale back instead of creating a second one.
    pub fn add_sale(&self, s: &NewSale) -> Result<String> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n = tx.execute(
            "INSERT INTO sales (payment_hash, client_ref, shop_id, promoter_id, kind, naira, amount, payout_amount, invoice, channel, log_ms, mirror, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT (shop_id, client_ref) DO NOTHING",
            params![
                s.payment_hash, s.client_ref, s.shop_id, s.promoter_id, s.kind, s.naira as i64, s.amount.to_string(),
                s.payout_amount.to_string(), s.invoice, s.channel, s.log_ms, s.mirror, now_ms()
            ],
        )?;
        if n == 0 {
            return Ok(tx.query_row("SELECT payment_hash FROM sales WHERE shop_id = ?1 AND client_ref = ?2", params![s.shop_id, s.client_ref], |r| r.get(0))?);
        }
        insert_event(
            &tx,
            "sale_logged",
            json!({
                "sale_hash": s.payment_hash, "shop": s.shop_id, "promoter": self.public_id(&s.promoter_id), "kind": s.kind,
                "naira": s.naira, "amount_shannons": s.amount.to_string(), "payout_shannons": s.payout_amount.to_string(),
                "channel": s.channel, "time_to_log_ms": s.log_ms, "device": s.device.as_deref().map(|d| self.public_id(d)),
            }),
        )?;
        tx.commit()?;
        Ok(s.payment_hash.clone())
    }

    /// Sales whose invoice still needs watching. Expired ones stay on the list for an hour,
    /// in case a payment was already in flight when the invoice ran out.
    pub fn open_sales(&self) -> Result<Vec<OpenSale>> {
        let now = now_ms();
        let c = self.lock();
        let mut s = c.prepare_cached(
            "SELECT payment_hash, invoice, status, mirror AND status = 'open' AND mirror_next_at <= ?1 FROM sales
             WHERE status = 'open' OR (status = 'expired' AND closed_at > ?2)",
        )?;
        Ok(s.query_map(params![now, now - 3_600_000], |r| {
            Ok(OpenSale { payment_hash: r.get(0)?, invoice: r.get(1)?, status: r.get(2)?, mirror_due: r.get(3)? })
        })?
        .collect::<Result<_, _>>()?)
    }

    /// Asks the hosted node to pay this sale's invoice.
    pub fn request_mirror(&self, sale: &str) -> Result<()> {
        self.lock().execute("UPDATE sales SET mirror = 1 WHERE payment_hash = ?1 AND status = 'open'", [sale])?;
        Ok(())
    }
    pub fn defer_mirror(&self, sale: &str, until: i64) -> Result<()> {
        self.lock().execute("UPDATE sales SET mirror_next_at = ?2 WHERE payment_hash = ?1", params![sale, until])?;
        Ok(())
    }

    /// Marks a sale paid and queues its payout, atomically. Safe to call any number of times:
    /// returns true only for the call that created the payout.
    pub fn record_paid(&self, sale: &str) -> Result<bool> {
        let now = now_ms();
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute("UPDATE sales SET status = 'paid', closed_at = ?2 WHERE payment_hash = ?1 AND status != 'paid'", params![sale, now])?;
        let n = tx.execute(
            "INSERT OR IGNORE INTO payouts (sale_hash, promoter_id, amount, next_at, created_at)
             SELECT payment_hash, promoter_id, payout_amount, ?2, ?2 FROM sales WHERE payment_hash = ?1",
            params![sale, now],
        )?;
        insert_event(&tx, if n == 1 { "sale_paid" } else { "duplicate_paid_ignored" }, json!({"sale_hash": sale}))?;
        tx.commit()?;
        Ok(n == 1)
    }

    pub fn record_expired(&self, sale: &str) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        if tx.execute("UPDATE sales SET status = 'expired', closed_at = ?2 WHERE payment_hash = ?1 AND status = 'open'", params![sale, now_ms()])? == 1 {
            insert_event(&tx, "sale_expired", json!({"sale_hash": sale}))?;
        }
        tx.commit()?;
        Ok(())
    }

    // --- payouts ---

    pub fn due_payouts(&self) -> Result<Vec<Payout>> {
        let c = self.lock();
        let mut s = c.prepare_cached(
            "SELECT sale_hash, promoter_id, amount, sending_since, payout_hash, waits
             FROM payouts WHERE status != 'sent' AND next_at <= ?1 ORDER BY created_at",
        )?;
        Ok(s.query_map([now_ms()], |r| {
            Ok(Payout {
                sale_hash: r.get(0)?,
                promoter_id: r.get(1)?,
                amount: r.get::<_, String>(2)?.parse().unwrap_or(0),
                sending_since: r.get(3)?,
                payout_hash: r.get(4)?,
                waits: r.get(5)?,
            })
        })?
        .collect::<Result<_, _>>()?)
    }

    /// Commits the intent to send, before anything is sent.
    pub fn begin_attempt(&self, sale: &str) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute("UPDATE payouts SET attempts = attempts + 1, sending_since = ?2, payout_hash = NULL WHERE sale_hash = ?1", params![sale, now_ms()])?;
        let n: u32 = tx.query_row("SELECT attempts FROM payouts WHERE sale_hash = ?1", [sale], |r| r.get(0))?;
        insert_event(&tx, "payout_attempt", json!({"sale_hash": sale, "attempt": n}))?;
        tx.commit()?;
        Ok(())
    }

    /// The node has accepted a payment for this sale; follow it until it resolves.
    pub fn track(&self, sale: &str, payout_hash: &str, next_at: i64) -> Result<()> {
        self.lock().execute(
            "UPDATE payouts SET payout_hash = ?2, sending_since = NULL, next_at = ?3, reason = 'in_flight' WHERE sale_hash = ?1",
            params![sale, payout_hash, next_at],
        )?;
        Ok(())
    }

    pub fn defer(&self, sale: &str, next_at: i64, reason: &str) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let old: Option<String> = tx.query_row("SELECT reason FROM payouts WHERE sale_hash = ?1", [sale], |r| r.get(0))?;
        tx.execute("UPDATE payouts SET next_at = ?2, waits = waits + 1, reason = ?3 WHERE sale_hash = ?1", params![sale, next_at, reason])?;
        if old.as_deref() != Some(reason) {
            insert_event(&tx, "payout_queued", json!({"sale_hash": sale, "reason": reason}))?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The last attempt is proven dead. The payout stays queued and will be tried again.
    pub fn attempt_failed(&self, sale: &str, next_at: i64, error: &str) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        tx.execute(
            "UPDATE payouts SET status = 'failed', sending_since = NULL, payout_hash = NULL, next_at = ?2, waits = waits + 1, reason = 'send_failed' WHERE sale_hash = ?1",
            params![sale, next_at],
        )?;
        insert_event(&tx, "payout_failed", json!({"sale_hash": sale, "error": error}))?;
        tx.commit()?;
        Ok(())
    }

    pub fn mark_sent(&self, sale: &str, payout_hash: &str) -> Result<()> {
        let now = now_ms();
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n = tx.execute(
            "UPDATE payouts SET status = 'sent', payout_hash = ?2, sending_since = NULL, sent_at = ?3, reason = NULL WHERE sale_hash = ?1 AND status != 'sent'",
            params![sale, payout_hash, now],
        )?;
        if n == 1 {
            let (created, attempts, amount, promoter): (i64, u32, String, String) =
                tx.query_row("SELECT created_at, attempts, amount, promoter_id FROM payouts WHERE sale_hash = ?1", [sale], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })?;
            insert_event(
                &tx,
                "payout_sent",
                json!({
                    "sale_hash": sale, "payout_hash": payout_hash, "promoter": self.public_id(&promoter),
                    "amount_shannons": amount, "attempts": attempts, "queue_delay_ms": now - created,
                }),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    // --- reading ---

    /// `promoter` in the result is always the public hash, never the id.
    pub fn receipts(&self, f: &ReceiptFilter) -> Result<Vec<Receipt>> {
        let c = self.lock();
        let mut s = c.prepare_cached(
            "SELECT s.payment_hash, h.name, s.promoter_id, s.kind, s.naira, s.amount, s.payout_amount, s.channel, s.status,
                    s.created_at, CASE s.status WHEN 'paid' THEN s.closed_at END, p.status, p.payout_hash, p.attempts, p.reason, p.sent_at
             FROM sales s JOIN shops h ON h.id = s.shop_id LEFT JOIN payouts p ON p.sale_hash = s.payment_hash
             WHERE (?1 IS NULL OR s.payment_hash = ?1) AND (?2 IS NULL OR s.promoter_id = ?2) AND (?3 IS NULL OR s.shop_id = ?3)
               AND (?4 IS NULL OR s.created_at < ?4) AND (NOT ?5 OR s.status = 'paid')
             ORDER BY s.created_at DESC LIMIT ?6",
        )?;
        Ok(s.query_map(params![f.sale, f.promoter, f.shop, f.before, f.paid_only, f.limit], |r| {
            Ok(Receipt {
                sale_hash: r.get(0)?,
                shop: r.get(1)?,
                promoter: self.public_id(&r.get::<_, String>(2)?),
                kind: r.get(3)?,
                naira: r.get::<_, i64>(4)? as u64,
                amount: r.get(5)?,
                payout_amount: r.get(6)?,
                channel: r.get(7)?,
                status: r.get(8)?,
                created_at: r.get(9)?,
                paid_at: r.get(10)?,
                payout_status: r.get(11)?,
                payout_hash: r.get(12)?,
                payout_attempts: r.get(13)?,
                payout_reason: r.get(14)?,
                sent_at: r.get(15)?,
            })
        })?
        .collect::<Result<_, _>>()?)
    }

    pub fn invoice(&self, sale: &str) -> Result<Option<String>> {
        Ok(self.lock().query_row("SELECT invoice FROM sales WHERE payment_hash = ?1", [sale], |r| r.get(0)).optional()?)
    }

    /// Paid sales, payouts sent, payouts waiting, total naira paid out.
    pub fn totals(&self, promoter: Option<&str>) -> Result<Value> {
        Ok(self.lock().query_row(
            "SELECT count(*), coalesce(sum(p.status = 'sent'), 0), coalesce(sum(p.status != 'sent'), 0),
                    coalesce(sum(CASE p.status WHEN 'sent' THEN s.naira END), 0),
                    CAST(coalesce(avg(CASE p.status WHEN 'sent' THEN p.sent_at - p.created_at END), 0) AS INTEGER)
             FROM payouts p JOIN sales s ON s.payment_hash = p.sale_hash WHERE ?1 IS NULL OR p.promoter_id = ?1",
            [promoter],
            |r| {
                Ok(json!({
                    "sales": r.get::<_, i64>(0)?, "sent": r.get::<_, i64>(1)?, "waiting": r.get::<_, i64>(2)?,
                    "earned_naira": r.get::<_, i64>(3)? as f64 * crate::config::CUT_PERCENT as f64 / 100.0,
                    "average_delay_ms": r.get::<_, i64>(4)?,
                }))
            },
        )?)
    }

    pub fn events_between(&self, from: i64, to: i64) -> Result<Vec<String>> {
        let c = self.lock();
        let mut s = c.prepare("SELECT id, at, type, data FROM events WHERE at >= ?1 AND at < ?2 ORDER BY id")?;
        let rows = s.query_map([from, to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?;
        rows.map(|r| {
            let (id, at, kind, data) = r?;
            let mut v = json!({"id": id, "at": iso(at), "type": kind});
            if let (Value::Object(o), Value::Object(d)) = (&mut v, serde_json::from_str(&data)?) {
                o.extend(d);
            }
            Ok(v.to_string())
        })
        .collect()
    }

    /// Every paid sale and its payout status, for the audit.
    pub fn paid_sales(&self) -> Result<Vec<(String, Option<String>)>> {
        let c = self.lock();
        let mut s = c.prepare("SELECT s.payment_hash, p.status FROM sales s LEFT JOIN payouts p ON p.sale_hash = s.payment_hash WHERE s.status = 'paid'")?;
        Ok(s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?)
    }
}

pub fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default()
}

fn wake(c: &Connection, promoter: &str) -> Result<()> {
    c.execute("UPDATE payouts SET next_at = ?2, waits = 0 WHERE promoter_id = ?1 AND status != 'sent'", params![promoter, now_ms()])?;
    Ok(())
}

fn insert_event(c: &Connection, kind: &str, data: Value) -> Result<()> {
    c.execute("INSERT INTO events (at, type, data) VALUES (?1, ?2, ?3)", params![now_ms(), kind, data.to_string()])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_and_sent_payouts_are_immutable() {
        let db = Db::memory();
        let (p, _) = db.add_promoter(DEMO_SHOP, "Ada", "02aa", "0x", None).unwrap().unwrap();
        let sale = NewSale {
            payment_hash: "0x1".into(),
            client_ref: "a".into(),
            shop_id: DEMO_SHOP.into(),
            promoter_id: p.clone(),
            kind: "demo",
            naira: 100,
            amount: 100,
            payout_amount: 5,
            invoice: "i".into(),
            channel: "in_person".into(),
            log_ms: None,
            mirror: false,
            device: None,
        };
        assert_eq!(db.add_sale(&sale).unwrap(), "0x1");
        // The same request again, with a fresh invoice, must return the first sale.
        assert_eq!(db.add_sale(&NewSale { payment_hash: "0x2".into(), ..sale }).unwrap(), "0x1");
        assert!(db.record_paid("0x1").unwrap());
        db.mark_sent("0x1", "0xp").unwrap();
        db.mark_sent("0x1", "0xq").unwrap();
        let c = db.lock();
        assert!(c.execute("UPDATE payouts SET status = 'pending'", []).is_err());
        assert!(c.execute("UPDATE events SET type = 'x'", []).is_err());
        assert!(c.execute("DELETE FROM events", []).is_err());
        drop(c);
        let log = db.events_between(0, i64::MAX).unwrap().join("\n");
        assert_eq!(log.matches("payout_sent").count(), 1);
        assert!(!log.contains(&p), "raw promoter id leaked into the public log");
    }
}
