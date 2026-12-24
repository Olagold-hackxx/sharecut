//! Gets every promoter's browser node to the point where it can be paid.
//!
//! A CKB channel locks about 100 CKB on *each* side, one-way or not, so a new promoter
//! cannot accept one with an empty wallet. The shop therefore sends starter test CKB first.
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use tracing::{info, warn};

use crate::ckb::{Script, ckb};
use crate::db::{Promoter, now_ms};
use crate::engine::{Engine, Reach};

/// 100 CKB for the channel, 61 for the change cell, 1 for fees.
const MIN_WALLET_CKB: u64 = 162;
/// What each side's channel reserve takes out of the funding amount.
const RESERVE_CKB: u64 = 100;

impl Engine {
    pub async fn run_onboarding(self: Arc<Self>) {
        let mut next_hosted_check = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(self.cfg.timing.poll_ms * 2)).await;
            if now_ms() >= next_hosted_check {
                match self.ensure_hosted_channel().await {
                    Ok(true) => next_hosted_check = now_ms() + 15_000,
                    Ok(false) => {}
                    Err(e) => {
                        warn!("hosted node: {e:#}");
                        next_hosted_check = now_ms() + 5_000;
                    }
                }
            }
            if let Err(e) = self.onboard_all().await {
                warn!("onboarding: {e:#}");
            }
        }
    }

    async fn onboard_all(&self) -> Result<()> {
        let reach = Reach::load(&self.shop).await?;
        for p in self.db.promoters()? {
            let online = reach.online(&p.pubkey);
            if online != p.online {
                self.db.set_online(&p, online)?;
            }
            if !online || p.mode != "browser" {
                continue;
            }
            match self.onboard(&p, &reach).await {
                Ok(stage) => self.db.set_stage(&p, stage)?,
                Err(e) => warn!(promoter = self.db.public_id(&p.id), "onboarding: {e:#}"),
            }
        }
        Ok(())
    }

    async fn onboard(&self, p: &Promoter, reach: &Reach) -> Result<&'static str> {
        let owed = self.db.owed(&p.id)?;
        let need = owed.max(ckb(self.cfg.channel.low_water_ckb));
        if reach.sendable(&p.pubkey).is_some_and(|s| s >= need) {
            return Ok("ready");
        }
        let now = now_ms();
        if let Some(c) = reach.channels(&p.pubkey).iter().find(|c| !c.is_ready() && !c.is_closing()) {
            if c.is_abandonable() && now - c.created_ms() > self.cfg.timing.open_timeout_ms as i64 {
                warn!(channel = c.channel_id, "channel never got funded, starting over");
                self.shop.abandon_channel(&c.channel_id).await?;
            }
            return Ok("opening");
        }
        // The node needs a moment to list a channel it has just been asked to open.
        if p.opened_at.is_some_and(|t| now - t < 10_000) {
            return Ok("opening");
        }

        let lock = Script::sighash(&p.lock_args)?;
        if self.ckb.balance(&lock).await? < ckb(MIN_WALLET_CKB) {
            let waiting = match &p.grant_tx {
                Some(tx) => !self.ckb.tx_committed(tx).await?,
                None => true,
            };
            let recent = p.grant_at.is_some_and(|t| now - t < self.cfg.timing.grant_retry_ms as i64);
            if recent && waiting {
                return Ok("funding");
            }
            if p.grants >= self.cfg.channel.max_grants_per_promoter {
                return Ok("needs_faucet");
            }
            // One grant at a time: a second transfer would try to spend the same coins.
            if let Some(tx) = self.db.last_grant_tx(now - self.cfg.timing.grant_retry_ms as i64)?
                && !self.ckb.tx_committed(&tx).await?
            {
                return Ok("funding");
            }
            self.db.begin_grant(&p.id)?;
            let Some(tx) = self.ckb.transfer(&lock.testnet_address()?, self.cfg.channel.grant_ckb).await? else {
                self.db.undo_grant(&p.id)?;
                return Ok("funding");
            };
            info!(promoter = self.db.public_id(&p.id), tx, "starter CKB sent");
            self.db.finish_grant(&p.id, &tx)?;
            return Ok("funding");
        }

        let funding = ckb(self.cfg.channel.funding_ckb).max(need + ckb(RESERVE_CKB + self.cfg.channel.low_water_ckb));
        self.db.mark_opened(&p.id)?;
        self.shop.open_channel(&p.pubkey, funding, true).await?;
        info!(promoter = self.db.public_id(&p.id), "opening one-way channel");
        Ok("opening")
    }

    /// Keeps one channel open from the hosted node to the shop. It pays for mirrored sales in
    /// one direction and carries hosted payouts back in the other.
    /// Returns whether the channel exists.
    async fn ensure_hosted_channel(&self) -> Result<bool> {
        if !self.hosted.peers().await?.contains(&self.shop_pubkey) {
            self.hosted.connect(&self.cfg.shop_node.local_addr).await?;
            return Ok(false);
        }
        let channels = self.hosted.channels().await?;
        if channels.iter().any(|c| c.pubkey == self.shop_pubkey && !c.is_closing()) {
            return Ok(true);
        }
        info!("opening the hosted node's channel to the shop");
        self.hosted.open_channel(&self.shop_pubkey, ckb(self.cfg.hosted_node.funding_ckb), false).await?;
        Ok(true)
    }
}
