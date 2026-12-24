mod api;
mod ckb;
mod config;
mod db;
mod engine;
mod fiber;
mod onboarding;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use tracing::{info, warn};

use crate::config::Config;
use crate::engine::{Engine, Fault};

#[derive(Parser)]
#[command(version, about = "ShareCut: referral payouts over CKB Fiber. Testnet only, no real money.")]
struct Cli {
    #[arg(short, long, default_value = "sharecut.toml")]
    config: PathBuf,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the payout service and the web pages.
    Serve,
    /// Add a pilot shop (or give an existing one a new key) and print its counter key.
    AddShop { id: String, name: String },
    /// Write one day's log (Lagos time) to <out>/<day>.jsonl. Existing lines are never changed.
    ExportLogs {
        /// YYYY-MM-DD. Defaults to yesterday.
        #[arg(long)]
        day: Option<chrono::NaiveDate>,
        #[arg(long, default_value = "pilot-logs")]
        out: PathBuf,
    },
    /// Check every payout against the shop node. Fails if any sale was paid twice.
    Audit,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into())).init();
    let cli = Cli::parse();
    let cfg = Config::load(&cli.config)?;
    let db = db::Db::open(&cfg.db)?;
    match cli.cmd {
        Cmd::Serve => serve(cfg, db).await,
        Cmd::AddShop { id, name } => {
            if id == db::DEMO_SHOP || id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                bail!("a shop id is letters, digits and dashes, and cannot be \"demo\"");
            }
            let key = api::new_shop_key();
            db.add_shop(&id, &name, &key)?;
            println!("Open this on the shop's phone (the key is shown only once):\n  /counter#{key}");
            Ok(())
        }
        Cmd::ExportLogs { day, out } => export_logs(&db, day, &out),
        Cmd::Audit => {
            let report = engine(cfg, db).await?.audit().await?;
            println!("{report:#}");
            if report["double_payouts"].as_array().is_some_and(|a| !a.is_empty())
                || report["marked_sent_but_not_on_node"].as_array().is_some_and(|a| !a.is_empty())
            {
                bail!("audit failed");
            }
            Ok(())
        }
    }
}

/// Waits for both FNN nodes, and refuses to go on if either is on the wrong chain.
async fn engine(cfg: Config, db: db::Db) -> Result<Engine> {
    let timeout = Duration::from_millis(cfg.timing.rpc_timeout_ms);
    let shop = fiber::Fiber::new(&cfg.shop_node.rpc_url, timeout);
    let hosted = fiber::Fiber::new(&cfg.hosted_node.rpc_url, timeout);
    let mut keys = Vec::new();
    for (name, node) in [("shop", &shop), ("hosted", &hosted)] {
        let node_info = loop {
            match node.node_info().await {
                Ok(i) => break i,
                Err(e) => {
                    warn!("waiting for the {name} node: {e}");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        };
        cfg.network.check_chain(&node_info.chain_hash)?;
        info!(name, version = node_info.version, pubkey = node_info.pubkey, address = node_info.default_funding_lock_script.testnet_address()?, "node ready");
        keys.push(node_info.pubkey);
    }
    let hosted_pubkey = keys.pop().context("hosted key")?;
    let shop_pubkey = keys.pop().context("shop key")?;
    Ok(Engine { ckb: ckb::CkbClient::new(&cfg.ckb), cfg, db, shop, hosted, shop_pubkey, hosted_pubkey, fault: Fault::from_env()? })
}

async fn serve(cfg: Config, db: db::Db) -> Result<()> {
    // Two services on one database could both decide to pay the same sale.
    let lock = std::fs::File::create(cfg.db.with_extension("lock"))?;
    if lock.try_lock().is_err() {
        bail!("another ShareCut service is already using {}", cfg.db.display());
    }
    let engine = Arc::new(engine(cfg, db).await?);
    if engine.fault != Fault::None {
        warn!(fault = ?engine.fault, "failure-lab fault is ON");
    }
    let app = api::router(engine.clone())?;
    let listener = tokio::net::TcpListener::bind(&engine.cfg.listen).await.with_context(|| format!("binding {}", engine.cfg.listen))?;
    info!("listening on http://{}", engine.cfg.listen);
    let payouts = tokio::spawn(engine.clone().run());
    let onboarding = tokio::spawn(engine.clone().run_onboarding());
    let web = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>());
    // If any part stops, exit and let systemd restart the whole service.
    tokio::select! {
        r = web => r.context("web server"),
        r = payouts => bail!("payout loop stopped: {r:?}"),
        r = onboarding => bail!("onboarding loop stopped: {r:?}"),
        _ = tokio::signal::ctrl_c() => Ok(()),
    }
}

fn export_logs(db: &db::Db, day: Option<chrono::NaiveDate>, out: &std::path::Path) -> Result<()> {
    let lagos = chrono::FixedOffset::east_opt(3600).context("offset")?;
    let day = day.unwrap_or_else(|| chrono::Utc::now().with_timezone(&lagos).date_naive() - chrono::Days::new(1));
    let from = day.and_time(chrono::NaiveTime::MIN).and_local_timezone(lagos).single().context("day")?.timestamp_millis();
    let mut text = db.events_between(from, from + 86_400_000)?.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    std::fs::create_dir_all(out)?;
    let file = out.join(format!("{day}.jsonl"));
    if let Ok(old) = std::fs::read_to_string(&file)
        && !text.starts_with(&old)
    {
        bail!("{} has lines that are not in the database; refusing to overwrite it", file.display());
    }
    std::fs::write(&file, &text)?;
    println!("{}: {} events", file.display(), text.lines().count());
    Ok(())
}
