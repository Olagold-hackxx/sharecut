use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::ckb::Script;
use crate::config::CUT_PERCENT;
use crate::db::{DEMO_SHOP, NewSale, Promoter, ReceiptFilter, now_ms, random_id};
use crate::engine::Engine;

const CHANNELS: [&str; 4] = ["in_person", "whatsapp_status", "group_chat", "other"];
const HOUR: i64 = 3_600_000;

/// (bucket, address) -> (window start, count)
type Hits = HashMap<(&'static str, IpAddr), (i64, u32)>;

pub struct App {
    engine: Arc<Engine>,
    hits: Mutex<Hits>,
    browser: Value,
}
type S = State<Arc<App>>;

pub struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!("{e:#}");
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong. Please try again.".into())
    }
}
type Res<T = Json<Value>> = Result<T, ApiError>;

fn bad(m: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, m.into())
}
fn not_found(m: &str) -> ApiError {
    ApiError(StatusCode::NOT_FOUND, m.into())
}

pub fn router(engine: Arc<Engine>) -> anyhow::Result<Router> {
    let cfg = &engine.cfg;
    // On testnet the browser uses the config bundled with fiber-js.
    let browser = match &cfg.browser {
        Some(b) => json!({"node_config": std::fs::read_to_string(&b.node_config)?, "chain_spec": std::fs::read_to_string(&b.chain_spec)?}),
        None => json!({}),
    };
    let web = cfg.web_dir.clone();
    let mut r = Router::new();
    for page in ["promoter", "counter", "receipts", "print"] {
        r = r.route_service(&format!("/{page}"), ServeFile::new(web.join(format!("{page}.html"))));
    }
    let assets = tower::ServiceBuilder::new()
        .layer(SetResponseHeaderLayer::overriding(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable")))
        .service(ServeDir::new(web.join("assets")).precompressed_br().precompressed_gzip());
    let set = |name: &'static str, value: &'static str| {
        SetResponseHeaderLayer::if_not_present(header::HeaderName::from_static(name), HeaderValue::from_static(value))
    };
    let app = Arc::new(App { engine, hits: Mutex::default(), browser });
    Ok(r.route("/api/config", get(config))
        .route("/api/health", get(health))
        .route("/api/promoters", post(register))
        .route("/api/promoters/me", get(me))
        .route("/api/promoters/me/mode", post(set_mode))
        .route("/api/promoters/{id}", get(promoter_card))
        .route("/api/sales", post(demo_sale))
        .route("/api/sales/{hash}", get(sale))
        .route("/api/sales/{hash}/pay-demo", post(pay_demo))
        .route("/api/counter", get(counter))
        .route("/api/counter/scan", post(counter_scan))
        .route("/api/counter/sales", post(counter_sale))
        .route("/api/receipts", get(receipts))
        .route("/r/{id}", get(open_link))
        .route("/ckb-rpc", post(ckb_proxy))
        .nest_service("/assets", assets)
        .fallback_service(ServeDir::new(web))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(CompressionLayer::new())
        // The browser Fiber node needs SharedArrayBuffer, which needs cross-origin isolation.
        .layer(set("cross-origin-opener-policy", "same-origin"))
        .layer(set("cross-origin-embedder-policy", "require-corp"))
        .layer(set("x-content-type-options", "nosniff"))
        .layer(set("referrer-policy", "same-origin"))
        .layer(set("cache-control", "no-cache"))
        .layer(set(
            "content-security-policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' ws: wss: blob: data:; \
             img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ))
        .with_state(app))
}

impl App {
    /// Fixed one-hour window per address.
    fn limit(&self, bucket: &'static str, addr: SocketAddr, headers: &HeaderMap, max: u32) -> Res<()> {
        // Only the local reverse proxy may speak for a client, and only its own entry counts.
        let forwarded = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|v| v.rsplit(',').next()?.trim().parse().ok());
        let ip = if addr.ip().is_loopback() { forwarded.unwrap_or(addr.ip()) } else { addr.ip() };
        let now = now_ms();
        let mut hits = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        if hits.len() > 10_000 {
            hits.retain(|_, (start, _)| now - *start < HOUR);
        }
        let h = hits.entry((bucket, ip)).or_insert((now, 0));
        if now - h.0 >= HOUR {
            *h = (now, 0);
        }
        h.1 += 1;
        if h.1 > max { Err(ApiError(StatusCode::TOO_MANY_REQUESTS, "Too many requests. Please wait a while and try again.".into())) } else { Ok(()) }
    }

    fn auth_promoter(&self, headers: &HeaderMap) -> Res<Promoter> {
        let token = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
        token
            .map(|t| self.engine.db.promoter_by_token(t))
            .transpose()?
            .flatten()
            .ok_or_else(|| ApiError(StatusCode::UNAUTHORIZED, "This device is not registered as a promoter.".into()))
    }

    fn auth_shop(&self, addr: SocketAddr, headers: &HeaderMap) -> Res<(String, String)> {
        let key = headers.get("x-shop-key").and_then(|v| v.to_str().ok()).unwrap_or_default();
        if let Some(shop) = self.engine.db.shop_by_key(key)? {
            return Ok(shop);
        }
        self.limit("key", addr, headers, self.engine.cfg.limits.key_attempts_per_hour)?;
        Err(ApiError(StatusCode::UNAUTHORIZED, "That shop key is not right.".into()))
    }

    fn shop_name(&self, id: &str) -> Res<String> {
        Ok(self.engine.db.shops()?.into_iter().find(|(s, _)| s == id).map(|(_, n)| n).unwrap_or_default())
    }

    /// Creates the invoice and stores its mapping before anyone can see it.
    async fn create_sale(&self, shop: &str, p: Promoter, req: SaleReq, kind: &'static str, max_naira: u64, device: Option<String>) -> Res<String> {
        let e = &self.engine;
        if req.naira == 0 || req.naira > max_naira {
            return Err(bad(&format!("Enter an amount from ₦1 to ₦{max_naira}.")));
        }
        if p.shop_id != shop {
            return Err(bad(&format!("{} is a promoter for {}, not for this shop.", p.name, self.shop_name(&p.shop_id)?)));
        }
        if !CHANNELS.contains(&req.channel.as_str()) {
            return Err(bad("Unknown referral channel."));
        }
        if !(8..=64).contains(&req.client_ref.len()) {
            return Err(bad("Bad client_ref."));
        }
        if let Some(hash) = e.db.sale_by_ref(shop, &req.client_ref)? {
            return Ok(hash);
        }
        let (amount, payout_amount) = e.cfg.amounts(req.naira);
        let expiry = if kind == "pilot" { e.cfg.timing.pilot_invoice_expiry_s } else { e.cfg.timing.demo_invoice_expiry_s };
        let inv = e.shop.new_invoice(amount, e.cfg.network.currency(), expiry, "ShareCut test sale (testnet, no real money)").await.map_err(|err| {
            tracing::warn!("new_invoice: {err}");
            ApiError(StatusCode::SERVICE_UNAVAILABLE, "The shop's payment node is not answering. Try again in a minute.".into())
        })?;
        Ok(e.db.add_sale(&NewSale {
            payment_hash: inv.payment_hash,
            client_ref: req.client_ref,
            shop_id: shop.into(),
            promoter_id: p.id,
            kind,
            naira: req.naira,
            amount,
            payout_amount,
            invoice: inv.address,
            channel: req.channel,
            log_ms: req.log_ms,
            mirror: kind == "pilot",
            device,
        })?)
    }
}

fn device(headers: &HeaderMap) -> Option<String> {
    headers.get("x-device").and_then(|v| v.to_str().ok()).filter(|v| (8..=64).contains(&v.len())).map(str::to_string)
}

async fn config(State(app): S) -> Res {
    let e = &app.engine;
    let shops: Vec<_> = e.db.shops()?.into_iter().map(|(id, name)| json!({"id": id, "name": name})).collect();
    Ok(Json(json!({
        "network": e.cfg.network,
        "cut_percent": CUT_PERCENT as u64,
        "shannons_per_naira": e.cfg.money.shannons_per_naira,
        "max_demo_naira": e.cfg.money.max_demo_naira,
        "shops": shops,
        "shop_node": {"pubkey": e.shop_pubkey, "address": e.cfg.shop_node.browser_addr},
        "browser": app.browser,
    })))
}

async fn health(State(app): S) -> Res<Response> {
    let e = &app.engine;
    let (shop, hosted) = tokio::join!(e.shop.node_info(), e.hosted.node_info());
    let ok = shop.is_ok() && hosted.is_ok();
    let body = json!({"ok": ok, "shop_node": shop.is_ok(), "hosted_node": hosted.is_ok(), "totals": e.db.totals(None)?});
    Ok((if ok { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE }, Json(body)).into_response())
}

// --- promoters ---

#[derive(Deserialize)]
struct RegisterReq {
    name: String,
    shop: String,
    pubkey: String,
    lock_args: String,
}

async fn register(State(app): S, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(req): Json<RegisterReq>) -> Res {
    let e = &app.engine;
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > 24 || name.chars().any(char::is_control) {
        return Err(bad("Enter a nickname of up to 24 letters."));
    }
    let key_ok = req.pubkey.len() == 66 && (req.pubkey.starts_with("02") || req.pubkey.starts_with("03")) && hex::decode(&req.pubkey).is_ok();
    if !key_ok {
        return Err(bad("That is not a Fiber node key."));
    }
    let lock = Script::sighash(&req.lock_args).map_err(|_| bad("That is not a CKB wallet."))?;
    if !e.db.shops()?.iter().any(|(id, _)| *id == req.shop) {
        return Err(bad("Unknown shop."));
    }
    app.limit("register", addr, &headers, e.cfg.limits.registrations_per_hour)?;
    if e.db.promoters_since(now_ms() - 24 * HOUR)? >= e.cfg.channel.max_new_promoters_per_day {
        return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, "Today's test money is used up. Please come back tomorrow.".into()));
    }
    let (id, token) =
        e.db.add_promoter(&req.shop, name, &req.pubkey.to_lowercase(), &lock.args, device(&headers).as_deref())?
            .ok_or_else(|| ApiError(StatusCode::CONFLICT, "This wallet is already registered.".into()))?;
    Ok(Json(json!({"id": id, "token": token})))
}

async fn me(State(app): S, headers: HeaderMap) -> Res {
    let p = app.auth_promoter(&headers)?;
    let db = &app.engine.db;
    let sales = db.receipts(&ReceiptFilter { promoter: Some(&p.id), paid_only: true, limit: 30, ..Default::default() })?;
    Ok(Json(json!({
        "id": p.id, "public_id": db.public_id(&p.id), "name": p.name, "shop": app.shop_name(&p.shop_id)?, "shop_id": p.shop_id,
        "mode": p.mode, "online": p.online, "stage": p.stage, "totals": db.totals(Some(&p.id))?, "sales": sales,
    })))
}

#[derive(Deserialize)]
struct ModeReq {
    mode: String,
}

async fn set_mode(State(app): S, headers: HeaderMap, Json(req): Json<ModeReq>) -> Res {
    let p = app.auth_promoter(&headers)?;
    if !["browser", "hosted"].contains(&req.mode.as_str()) {
        return Err(bad("Unknown mode."));
    }
    if p.mode != req.mode {
        app.engine.db.set_mode(&p, &req.mode)?;
    }
    Ok(Json(json!({"mode": req.mode})))
}

async fn promoter_card(State(app): S, Path(id): Path<String>) -> Res {
    let p = app.engine.db.promoter(&id)?.ok_or_else(|| not_found("We don't know that promoter code."))?;
    Ok(Json(json!({"id": p.id, "name": p.name, "shop_id": p.shop_id, "shop": app.shop_name(&p.shop_id)?})))
}

#[derive(Deserialize)]
struct LinkQuery {
    c: Option<String>,
    /// Chinese is the default. English links say so.
    lang: Option<String>,
}

/// Every shared link and QR points here, so opens can be counted per channel.
async fn open_link(State(app): S, Path(id): Path<String>, Query(q): Query<LinkQuery>) -> Res<Redirect> {
    let db = &app.engine.db;
    let Some(p) = db.promoter(&id)? else { return Ok(Redirect::to("/")) };
    let channel = q.c.as_deref().filter(|c| CHANNELS.contains(c)).unwrap_or("in_person");
    db.log("link_opened", json!({"promoter": db.public_id(&p.id), "channel": channel}))?;
    let lang = if q.lang.as_deref() == Some("en") { "&lang=en" } else { "" };
    Ok(Redirect::to(&format!("/?ref={}&c={channel}{lang}", p.id)))
}

// --- demo shop ---

#[derive(Deserialize)]
struct SaleReq {
    promoter: String,
    naira: u64,
    channel: String,
    /// Made up by the client, so a retried request cannot log a second sale.
    client_ref: String,
    log_ms: Option<i64>,
}

async fn demo_sale(State(app): S, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(mut req): Json<SaleReq>) -> Res {
    app.limit("sale", addr, &headers, app.engine.cfg.limits.sales_per_hour)?;
    let p = app.engine.db.promoter(&req.promoter)?.ok_or_else(|| not_found("We don't know that promoter code."))?;
    req.log_ms = None;
    let hash = app.create_sale(DEMO_SHOP, p, req, "demo", app.engine.cfg.money.max_demo_naira, device(&headers)).await?;
    sale_json(&app, &hash)
}

fn sale_json(app: &App, hash: &str) -> Res {
    let db = &app.engine.db;
    let receipt = db.receipts(&ReceiptFilter { sale: Some(hash), limit: 1, ..Default::default() })?.pop().ok_or_else(|| not_found("No such sale."))?;
    let invoice = if receipt.kind == "demo" { db.invoice(hash)? } else { None };
    Ok(Json(json!({"receipt": receipt, "invoice": invoice})))
}

async fn sale(State(app): S, Path(hash): Path<String>) -> Res {
    sale_json(&app, &hash)
}

/// Lets a visitor without a funded wallet finish the demo: the hosted node pays for them.
async fn pay_demo(State(app): S, Path(hash): Path<String>) -> Res {
    let body = sale_json(&app, &hash)?;
    if body.0["receipt"]["kind"] != "demo" {
        return Err(bad("Only demo sales can be paid this way."));
    }
    app.engine.db.request_mirror(&hash)?;
    Ok(body)
}

// --- shop counter ---

async fn counter(State(app): S, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Res {
    let (id, name) = app.auth_shop(addr, &headers)?;
    let sales = app.engine.db.receipts(&ReceiptFilter { shop: Some(&id), limit: 20, ..Default::default() })?;
    Ok(Json(json!({"id": id, "name": name, "sales": sales})))
}

#[derive(Deserialize)]
struct ScanReq {
    promoter: String,
}

async fn counter_scan(State(app): S, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(req): Json<ScanReq>) -> Res {
    let (shop, _) = app.auth_shop(addr, &headers)?;
    let db = &app.engine.db;
    let p = db.promoter(&req.promoter)?.ok_or_else(|| not_found("We don't know that promoter code."))?;
    db.log("qr_scanned", json!({"shop": shop, "promoter": db.public_id(&p.id)}))?;
    if p.shop_id != shop {
        return Err(bad(&format!("{} is a promoter for {}, not for this shop.", p.name, app.shop_name(&p.shop_id)?)));
    }
    Ok(Json(json!({"id": p.id, "name": p.name})))
}

async fn counter_sale(State(app): S, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(req): Json<SaleReq>) -> Res {
    let (shop, _) = app.auth_shop(addr, &headers)?;
    let p = app.engine.db.promoter(&req.promoter)?.ok_or_else(|| not_found("We don't know that promoter code."))?;
    let hash = app.create_sale(&shop, p, req, "pilot", app.engine.cfg.money.max_pilot_naira, device(&headers)).await?;
    sale_json(&app, &hash)
}

// --- public ---

#[derive(Deserialize)]
struct ReceiptQuery {
    before: Option<i64>,
}

async fn receipts(State(app): S, headers: HeaderMap, Query(q): Query<ReceiptQuery>) -> Res {
    let db = &app.engine.db;
    // The page sends this once per visit, when the visitor is a promoter (RQ3).
    if headers.contains_key("x-visit")
        && let Ok(p) = app.auth_promoter(&headers)
    {
        db.log("receipts_viewed", json!({"promoter": db.public_id(&p.id)}))?;
    }
    let rows = db.receipts(&ReceiptFilter { before: q.before, paid_only: true, limit: 50, ..Default::default() })?;
    Ok(Json(json!({"receipts": rows, "totals": db.totals(None)?})))
}

/// Same-origin CKB RPC for browser nodes, limited to what a wallet needs.
async fn ckb_proxy(State(app): S, Json(body): Json<Value>) -> Res {
    let allowed = |c: &Value| {
        c["method"].as_str().is_some_and(|m| {
            m.starts_with("get_")
                || ["send_transaction", "estimate_fee_rate", "estimate_cycles", "test_tx_pool_accept", "tx_pool_info", "local_node_info"].contains(&m)
        })
    };
    let ok = match &body {
        Value::Array(calls) => calls.len() <= 50 && calls.iter().all(allowed),
        one => allowed(one),
    };
    if !ok {
        return Err(ApiError(StatusCode::FORBIDDEN, "That CKB method is not available here.".into()));
    }
    app.engine.ckb.raw(&body).await.map(Json).map_err(|e| {
        tracing::warn!("ckb proxy: {e:#}");
        ApiError(StatusCode::BAD_GATEWAY, "The CKB network is not answering.".into())
    })
}

/// Shop keys are typed on a phone, so keep them short enough but still unguessable.
pub fn new_shop_key() -> String {
    random_id(16)
}
