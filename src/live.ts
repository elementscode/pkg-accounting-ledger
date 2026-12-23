import { Channel } from "@elements/app";

/** What is sent when a transaction is posted: only its id. A page reads its rows again. */
export interface PostedChange {
  transactionId: string;
}

/**
 * Notified when a transaction is posted. The equation page listens to it
 * and reads its page of the worksheet again, so a transaction posted in
 * another session appears for everyone who has the worksheet open.
 */
export const postedChanges = new Channel<PostedChange>("accountingLedgerPostedChanges");

/**
 * Tells every open equation page that a transaction was posted.
 *
 * @server
 */
export function announcePosted(transactionId: string): void {
  postedChanges.notify({ transactionId });
}
