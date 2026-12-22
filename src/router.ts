import { Router } from "@elements/app";
import account from "./pages/account";
import accounts from "./pages/accounts";
import compare from "./pages/compare";
import journal from "./pages/journal";
import overview from "./pages/overview";
import review from "./pages/review";
import rules from "./pages/rules";
import statements from "./pages/statements";
import transaction from "./pages/transaction";

/**
 * The ledger's pages. The app mounts it at the path it passed to configure:
 *
 *   app.route("/ledger/*", ledger.router);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/", overview);
router.route("/journal", journal);
router.route("/transactions/:reference", transaction);
router.route("/accounts", accounts);
router.route("/accounts/:code", account);
router.route("/statements", statements);
router.route("/statements/compare", compare);
router.route("/review", review);
router.route("/rules", rules);
