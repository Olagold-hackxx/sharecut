import { t } from "./lang";

/** Why a payout has not arrived yet, in plain words. `name` is null on the promoter's own page. */
export function waiting(reason: string | null, name: string | null): string {
  switch (reason) {
    case "promoter_offline": return name ? t("{name}'s page is closed. The payout is saved and goes out when they open it.", { name }) : t("Your wallet was closed. The payout is saved and goes out when you connect.");
    case "no_channel": case "channel_low": return name ? t("{name}'s wallet is still being set up. The payout is saved.", { name }) : t("Your wallet is still being set up. The payout is saved.");
    case "send_failed": return t("The last try didn't go through. Trying again.");
    case "node_unreachable": case "checking_last_attempt": return t("The shop's node is restarting. The payout is saved.");
    default: return t("Sending now.");
  }
}
