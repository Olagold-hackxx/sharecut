use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

/// Genesis block hashes, compared against what the FNN node reports at startup.
pub const MAINNET_GENESIS: &str = "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5";
pub const TESTNET_GENESIS: &str = "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606";

/// The promoter's cut of every referred sale.
pub const CUT_PERCENT: u128 = 5;
pub const SHANNONS_PER_CKB: u64 = 100_000_000;

/// There is deliberately no mainnet variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    Testnet,
    Devnet,
}

impl Network {
    pub fn currency(self) -> &'static str {
        match self {
            Network::Testnet => "Fibt",
            Network::Devnet => "Fibd",
        }
    }

    pub fn check_chain(self, chain_hash: &str) -> Result<()> {
        if chain_hash == MAINNET_GENESIS {
            bail!("the Fiber node is on CKB mainnet; ShareCut is testnet only");
        }
        if self == Network::Testnet && chain_hash != TESTNET_GENESIS {
            bail!("the Fiber node is not on CKB testnet (chain hash {chain_hash})");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub network: Network,
    #[serde(default = "d_listen")]
    pub listen: String,
    pub db: PathBuf,
    #[serde(default = "d_web")]
    pub web_dir: PathBuf,
    pub shop_node: ShopNode,
    pub hosted_node: HostedNode,
    pub ckb: Ckb,
    #[serde(default)]
    pub channel: Channel,
    #[serde(default)]
    pub money: Money,
    #[serde(default)]
    pub timing: Timing,
    #[serde(default)]
    pub limits: Limits,
    /// Devnet only: the browser has no bundled config for a private chain.
    pub browser: Option<Browser>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShopNode {
    pub rpc_url: String,
    /// Address browsers dial, e.g. `/dns4/fiber.example.com/tcp/443/wss`.
    pub browser_addr: String,
    /// Address the hosted node dials, e.g. `/ip4/127.0.0.1/tcp/8228`.
    pub local_addr: String,
}

/// Second FNN node on the same VPS. It pays the testnet invoices that mirror cash sales,
/// and receives payouts for promoters who use the hosted (custodial) account.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostedNode {
    pub rpc_url: String,
    #[serde(default = "d_hosted_funding")]
    pub funding_ckb: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ckb {
    pub rpc_url: String,
    #[serde(default = "d_cli")]
    pub cli_path: PathBuf,
    /// Key of the faucet-funded wallet that sends starter CKB. Keep it separate from the
    /// FNN node's key, so the two never race to spend the same cells.
    pub grant_key_path: PathBuf,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Channel {
    pub funding_ckb: u64,
    /// Open another channel when the best one can send less than this.
    pub low_water_ckb: u64,
    /// Starter CKB for a promoter's wallet: 100 locked in the channel, 61 for the change
    /// cell, the rest fees.
    pub grant_ckb: u64,
    pub max_grants_per_promoter: u32,
    pub max_new_promoters_per_day: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Money {
    /// Test shannons that stand for one naira. 1,000,000 makes ₦5,000 a 50 CKB invoice.
    pub shannons_per_naira: u64,
    pub max_demo_naira: u64,
    pub max_pilot_naira: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Timing {
    pub poll_ms: u64,
    pub rpc_timeout_ms: u64,
    pub backoff_min_ms: u64,
    pub backoff_max_ms: u64,
    /// How long to wait after a send with an unknown outcome before looking for it in
    /// `list_payments`. Must be longer than `rpc_timeout_ms`.
    pub resolve_grace_ms: u64,
    pub demo_invoice_expiry_s: u64,
    pub pilot_invoice_expiry_s: u64,
    pub open_timeout_ms: u64,
    pub grant_retry_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Limits {
    pub registrations_per_hour: u32,
    pub sales_per_hour: u32,
    pub key_attempts_per_hour: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Browser {
    pub node_config: PathBuf,
    pub chain_spec: PathBuf,
}

fn d_listen() -> String {
    "127.0.0.1:8080".into()
}
fn d_web() -> PathBuf {
    "web/dist".into()
}
fn d_cli() -> PathBuf {
    ".cache/bin/ckb-cli".into()
}
fn d_hosted_funding() -> u64 {
    50_000
}

impl Default for Channel {
    fn default() -> Self {
        Self { funding_ckb: 500, low_water_ckb: 10, grant_ckb: 200, max_grants_per_promoter: 3, max_new_promoters_per_day: 50 }
    }
}

impl Default for Money {
    fn default() -> Self {
        Self { shannons_per_naira: 1_000_000, max_demo_naira: 20_000, max_pilot_naira: 1_000_000 }
    }
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            poll_ms: 1_000,
            rpc_timeout_ms: 20_000,
            backoff_min_ms: 2_000,
            backoff_max_ms: 60_000,
            resolve_grace_ms: 45_000,
            demo_invoice_expiry_s: 30 * 60,
            // The cash already changed hands, so the mirror invoice must outlive any outage.
            pilot_invoice_expiry_s: 14 * 24 * 60 * 60,
            open_timeout_ms: 5 * 60_000,
            grant_retry_ms: 5 * 60_000,
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self { registrations_per_hour: 10, sales_per_hour: 120, key_attempts_per_hour: 30 }
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
        let cfg: Config = toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<()> {
        if self.timing.resolve_grace_ms <= self.timing.rpc_timeout_ms {
            bail!("timing.resolve_grace_ms must be longer than timing.rpc_timeout_ms");
        }
        if self.money.shannons_per_naira == 0 || !self.money.shannons_per_naira.is_multiple_of(100) {
            bail!("money.shannons_per_naira must be a multiple of 100, so a 5% cut is exact");
        }
        // Browser nodes accept a channel only if 100 CKB is left after the ~99 CKB reserve.
        // Below that they ignore the request without a word, and onboarding never ends.
        if self.channel.funding_ckb < 200 {
            bail!("channel.funding_ckb must be at least 200");
        }
        if self.network == Network::Devnet && self.browser.is_none() {
            bail!("devnet needs a [browser] section");
        }
        Ok(())
    }

    /// (invoice amount, promoter's cut) in shannons.
    pub fn amounts(&self, naira: u64) -> (u128, u128) {
        let amount = naira as u128 * self.money.shannons_per_naira as u128;
        (amount, amount * CUT_PERCENT / 100)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mainnet_is_refused_on_every_network() {
        assert!(Network::Testnet.check_chain(MAINNET_GENESIS).is_err());
        assert!(Network::Devnet.check_chain(MAINNET_GENESIS).is_err());
        assert!(Network::Testnet.check_chain(TESTNET_GENESIS).is_ok());
        assert!(Network::Testnet.check_chain("0x00").is_err());
        assert!(toml::from_str::<Config>("network = \"mainnet\"").is_err());
    }
}
