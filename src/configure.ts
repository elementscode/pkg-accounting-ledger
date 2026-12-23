import { ForbiddenError } from "@elements/app";
import { Account, Classification, ImportedTransaction, LedgerAction } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.ledger`.
 */
export interface LedgerOptions {
  /** The path the app routes the ledger's pages under. Links in the pages start with it. */
  path?: string;
}

/**
 * Functions the app passes to the ledger. A name starting with `on` is an
 * event the ledger reports. A plain verb is a function the app supplies.
 */
export interface LedgerHooks {
  /**
   * Decides whether the current session may take an action in the ledger.
   * It returns true to allow. Anything else refuses: false, no return
   * value, a throw, or no `authorize` passed at all. Every page function,
   * every `@rpc` function and every write to the journal calls it first
   * with the action it performs. A hook that takes no argument allows or
   * refuses every action alike. It may return a promise.
   */
  authorize?: (action: LedgerAction) => boolean | Promise<boolean>;

  /**
   * Suggests the account an imported transaction belongs to, from the
   * transaction and the chart of accounts. The ledger calls it for a
   * transaction no saved rule matches, and stores the answer for a person
   * to approve. It may return a promise. A throw keeps the transaction for
   * review with the error text as the reason.
   */
  classify?: (
    transaction: ImportedTransaction,
    accounts: Account[],
  ) => Classification | Promise<Classification>;
}

const DEFAULTS: Required<LedgerOptions> = {
  path: "/ledger",
};

let options: Required<LedgerOptions> = DEFAULTS;

let hooks: LedgerHooks = {};

/**
 * Sets the ledger's options and hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: LedgerOptions, fns?: LedgerHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function ledgerOptions(): Required<LedgerOptions> {
  return options;
}

/**
 * Returns the value of a hook that may be async. A hook the app passes can
 * query the database, and the build then makes it async. The build awaits
 * this call, so the functions that call hooks are written like the rest of
 * the package, without `await`.
 *
 * @redirect to=settleHookAsync
 */
export function settleHook<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleHookAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

/**
 * Throws unless the app's `authorize` hook allows the current session to
 * take the action. The ledger decides, and only an answer of true allows:
 * no hook, false, no return value or any other value refuses. An error the
 * hook throws passes through as it is. The hook's answer is waited for, so
 * a hook that reads the user's roles from the database refuses before
 * anything is loaded or written.
 *
 * @server
 */
export function authorize(action: LedgerAction): void {
  if (!hooks.authorize) {
    throw new ForbiddenError("@elements/ledger: pass an authorize function to ledger.configure() to allow access.");
  }

  if (settleHook(hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/** @server */
export function ledgerHooks(): LedgerHooks {
  return hooks;
}
