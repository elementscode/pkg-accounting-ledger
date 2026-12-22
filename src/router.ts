import { Router } from "@elements/app";
import account from "./pages/account";
import accounts from "./pages/accounts";
import journal from "./pages/journal";
import transaction from "./pages/transaction";

/**
 * The ledger's pages. The app mounts it at the path it passed to configure:
 *
 *   app.route("/ledger/*", ledgerRouter);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/journal", journal);
router.route("/transactions/:reference", transaction);
router.route("/accounts", accounts);
router.route("/accounts/:code", account);
