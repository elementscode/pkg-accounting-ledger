import { AuthError, ForbiddenError, session } from "@elements/app";
import { Account, Classification, ImportedTransaction, AccountingLedgerAction } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as
 * `config.accountingLedger`. The ledger has none today. Where its pages are
 * routed is the app's `index.ts`, and where they link to is the `links`
 * each page's template is given.
 */
export interface AccountingLedgerOptions {}

/**
 * Functions the app passes to the ledger. A name starting with `on` is an
 * event the ledger reports. A plain verb is a function the app supplies.
 */
export interface AccountingLedgerHooks {
  /**
   * Decides whether the current session may take an action in the ledger.
   * It returns true to allow. Anything else refuses: false, no return
   * value, a throw, or no `authorize` passed at all. Every page function,
   * every `@rpc` function and every write to the journal calls it first
   * with the action it performs. A hook that takes no argument allows or
   * refuses every action alike. It may return a promise. It is asked only
   * about a signed-in user: with nobody signed in, the ledger throws
   * AuthError and does not call it.
   */
  authorize?: (action: AccountingLedgerAction) => boolean | Promise<boolean>;

  /**
   * Suggests the account an imported transaction belongs to, from the
   * transaction and the chart of accounts. The ledger calls it for a
   * transaction no saved rule matches, and stores the answer for a person
   * to approve. It may return a promise. A throw keeps the transaction for
   * review with no suggestion, and the error goes to the app's log.
   */
  classify?: (
    transaction: ImportedTransaction,
    accounts: Account[],
  ) => Classification | Promise<Classification>;
}

const DEFAULTS: Required<AccountingLedgerOptions> = {};

let options: Required<AccountingLedgerOptions> = DEFAULTS;

let hooks: AccountingLedgerHooks = {};

/**
 * Sets the ledger's options and hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: AccountingLedgerOptions, fns?: AccountingLedgerHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function accountingLedgerOptions(): Required<AccountingLedgerOptions> {
  return options;
}

/**
 * Throws unless the app's `authorize` hook allows the current session to
 * take the action. The ledger decides, and only an answer of true allows:
 * no hook, false, no return value or any other value refuses. With nobody
 * signed in it is an AuthError before the hook is called. An error the
 * hook throws passes through as it is. A call of `authorize(action)` runs
 * authorizeAsync, which the build awaits, so a hook that reads the user's
 * roles from the database refuses before anything is loaded or written.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: AccountingLedgerAction): void {
  throw new Error("@elements/accounting-ledger: authorize() is called through authorizeAsync().");
}

/*
 * The actions the hook is asked about when nobody is signed in. There is
 * none: every action reads or changes the books of the business, so each
 * needs a user. The package has no public page, form, link or webhook.
 */
const PUBLIC_ACTIONS: readonly AccountingLedgerAction[] = [];

/**
 * Waits for the app's `authorize` hook and throws unless it returned true.
 *
 * @server
 */
export async function authorizeAsync(action: AccountingLedgerAction): Promise<void> {
  // The hook never decides for nobody: a hook that allows everything, or
  // one that compares two ids that are both null, still opens nothing. The
  // error is the one a missing sign-in gives everywhere, so an app that
  // sends such a request to its sign-in page does so here too.
  if (!session.isLoggedIn() && !PUBLIC_ACTIONS.includes(action)) {
    throw new AuthError();
  }

  // The one message kept says what an app with no hook has to do.
  if (!hooks.authorize) {
    throw new ForbiddenError("@elements/accounting-ledger: pass an authorize function to accountingLedger.configure() to allow access.");
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/** @server */
export function accountingLedgerHooks(): AccountingLedgerHooks {
  return hooks;
}
