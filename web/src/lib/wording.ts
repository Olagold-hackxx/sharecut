/** Why a payout has not arrived yet, in plain words. */
export function waiting(reason: string | null, name: string, own = false): string {
  const page = own ? "Your wallet was" : `${name}'s page is`;
  switch (reason) {
    case "promoter_offline": return `${page} closed. The payout is saved and goes out when ${own ? "you connect" : "they open it"}.`;
    case "no_channel": case "channel_low": return `${own ? "Your" : `${name}'s`} wallet is still being set up. The payout is saved.`;
    case "send_failed": return "The last try didn't go through. Trying again.";
    case "node_unreachable": case "checking_last_attempt": return "The shop's node is restarting. The payout is saved.";
    default: return "Sending now.";
  }
}
