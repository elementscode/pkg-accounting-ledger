import { Router } from "@elements/app";
import accounts from "./pages/accounts";

/**
 * The ledger's pages. The app mounts it at the path it passed to configure:
 *
 *   app.route("/ledger/*", ledger.router);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/accounts", accounts);
