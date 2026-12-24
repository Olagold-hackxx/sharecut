//! The few on-chain operations ShareCut needs: balances, and starter CKB for promoters.
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::SHANNONS_PER_CKB;

const SIGHASH_CODE_HASH: &str = "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Script {
    pub code_hash: String,
    pub hash_type: String,
    pub args: String,
}

impl Script {
    /// The standard single-key lock, the only kind a browser node's wallet uses.
    pub fn sighash(args: &str) -> Result<Self> {
        let raw = hex::decode(args.strip_prefix("0x").unwrap_or(args)).context("lock args are not hex")?;
        if raw.len() != 20 {
            bail!("lock args must be 20 bytes");
        }
        Ok(Self { code_hash: SIGHASH_CODE_HASH.into(), hash_type: "type".into(), args: format!("0x{}", hex::encode(raw)) })
    }

    /// Full-format testnet address (RFC 21).
    pub fn testnet_address(&self) -> Result<String> {
        let hash_type = match self.hash_type.as_str() {
            "data" => 0u8,
            "type" => 1,
            "data1" => 2,
            "data2" => 4,
            t => bail!("unknown hash type {t}"),
        };
        let mut payload = vec![0u8];
        payload.extend(hex::decode(self.code_hash.trim_start_matches("0x"))?);
        payload.push(hash_type);
        payload.extend(hex::decode(self.args.trim_start_matches("0x"))?);
        // CKB full addresses are longer than BIP-350 allows, so the length check is skipped.
        Ok(bech32::encode::<LongBech32m>(bech32::Hrp::parse("ckt")?, &payload)?)
    }
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum LongBech32m {}
impl bech32::Checksum for LongBech32m {
    type MidstateRepr = u32;
    const CODE_LENGTH: usize = 1023;
    const CHECKSUM_LENGTH: usize = bech32::Bech32m::CHECKSUM_LENGTH;
    const GENERATOR_SH: [u32; 5] = bech32::Bech32m::GENERATOR_SH;
    const TARGET_RESIDUE: u32 = bech32::Bech32m::TARGET_RESIDUE;
}

#[derive(Clone)]
pub struct CkbClient {
    http: reqwest::Client,
    url: String,
    cli: PathBuf,
    key: PathBuf,
}

impl CkbClient {
    pub fn new(cfg: &crate::config::Ckb) -> Self {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().expect("http client");
        Self { http, url: cfg.rpc_url.clone(), cli: cfg.cli_path.clone(), key: cfg.grant_key_path.clone() }
    }

    pub async fn raw(&self, body: &Value) -> Result<Value> {
        Ok(self.http.post(&self.url).json(body).send().await?.json().await?)
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let v = self.raw(&json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})).await?;
        match v.get("error") {
            Some(e) if !e.is_null() => bail!("{method}: {e}"),
            _ => Ok(v["result"].clone()),
        }
    }

    pub async fn balance(&self, lock: &Script) -> Result<u128> {
        let key = json!({
            "script": lock, "script_type": "lock",
            "filter": {"output_data_len_range": ["0x0", "0x1"], "script_len_range": ["0x0", "0x1"]},
        });
        let v = self.call("get_cells_capacity", json!([key])).await?;
        Ok(v["capacity"].as_str().map(crate::fiber::parse_hex).unwrap_or(0))
    }

    pub async fn tx_committed(&self, hash: &str) -> Result<bool> {
        Ok(self.call("get_transaction", json!([hash])).await?["tx_status"]["status"] == "committed")
    }

    /// Sends plain CKB from the grant wallet and returns the transaction hash, or `Ok(None)`
    /// when the transfer was refused. An error means the outcome is unknown.
    pub async fn transfer(&self, to: &str, ckb: u64) -> Result<Option<String>> {
        let home = std::env::temp_dir().join("sharecut-ckb-cli");
        std::fs::create_dir_all(&home)?;
        let out = tokio::time::timeout(
            Duration::from_secs(60),
            tokio::process::Command::new(&self.cli)
                .args(["--url", &self.url, "wallet", "transfer", "--fee-rate", "2000", "--to-address", to])
                .args(["--capacity", &ckb.to_string(), "--privkey-path"])
                .arg(&self.key)
                .env("HOME", home)
                .kill_on_drop(true)
                .output(),
        )
        .await
        .context("ckb-cli timed out")?
        .with_context(|| format!("running {}", self.cli.display()))?;
        if !out.status.success() {
            tracing::warn!("ckb-cli: {}", String::from_utf8_lossy(&out.stderr).trim());
            return Ok(None);
        }
        let text = String::from_utf8_lossy(&out.stdout);
        text.split_whitespace()
            .find(|w| w.len() == 66 && w.starts_with("0x"))
            .map(|w| Some(w.to_string()))
            .ok_or_else(|| anyhow!("ckb-cli printed no transaction hash: {text}"))
    }
}

pub fn ckb(n: u64) -> u128 {
    n as u128 * SHANNONS_PER_CKB as u128
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_matches_fnn_test_wallet() {
        // Node 1's wallet in nervosnetwork/fiber tests/nodes/1/ckb/wallet.
        let addr = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgx5lf4pczpamsfam48evs0c8nvwqqa59qapt46f";
        let (_, payload) =
            bech32::primitives::decode::CheckedHrpstring::new::<LongBech32m>(addr).map(|c| (c.hrp(), c.byte_iter().collect::<Vec<u8>>())).unwrap();
        let script = Script::sighash(&hex::encode(&payload[34..])).unwrap();
        assert_eq!(hex::encode(&payload[1..33]), SIGHASH_CODE_HASH[2..]);
        assert_eq!(script.testnet_address().unwrap(), addr);
    }

    #[test]
    fn odd_lock_args_are_rejected() {
        assert!(Script::sighash("0x1234").is_err());
        assert!(Script::sighash("zz").is_err());
    }
}
