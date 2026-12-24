import { session } from "@elements/app";
import { AccountingLedgerHooks, AccountingLedgerOptions, configure as setHooks } from "./configure";

/** The id of the user the tests sign in as. */
export const TEST_USER = "0190b000-0000-7000-8000-000000000001";

/** Signs the test's session in, so the ledger asks the authorize hook. */
export function signIn(): void {
  session.login(TEST_USER);
}

/**
 * Sets the ledger up as an app does and signs a user in, because the
 * ledger refuses a request with no user before it asks a hook. A test
 * starts with nobody signed in. signed-out.test.ts tests that refusal.
 */
export function configure(opts?: AccountingLedgerOptions, fns?: AccountingLedgerHooks): void {
  signIn();
  setHooks(opts, fns);
}
