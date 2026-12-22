/**
 * Plain values from the app's config.jsoc, passed as `config.ledger`.
 */
export interface LedgerOptions {
  /** The path the app mounts `router` at. Links in the pages start with it. */
  path?: string;
}

/**
 * Functions the app passes to the ledger. A name starting with `on` is an
 * event the ledger reports. A plain verb is a function the app supplies.
 */
export interface LedgerHooks {
  /**
   * Decides whether the current session may use the ledger. It throws to
   * refuse. Every page and every `@rpc` function of the ledger calls it
   * first. With no `authorize` passed, they refuse.
   */
  authorize?: () => void;
}

const DEFAULTS: Required<LedgerOptions> = {
  path: "/ledger",
};

let options: Required<LedgerOptions> = DEFAULTS;

let hooks: LedgerHooks = {};

/**
 * Sets the ledger's options and hooks. Call it in the app's index.ts before
 * `app.start(config)`.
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
 * Throws unless the app's `authorize` hook allows the current session.
 *
 * @server
 */
export function authorize(): void {
  if (!hooks.authorize) {
    throw new Error("@elements/ledger: pass an authorize function to ledger.configure() to allow access.");
  }

  hooks.authorize();
}
