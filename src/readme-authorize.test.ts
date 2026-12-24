import { AuthError, ForbiddenError, equal, session, test } from "@elements/app";
import { configure } from "./configure";
import * as ledger from "./index";
import { AccountingLedgerAction } from "./models";
import accountsLoad from "./pages/accounts";
import { RESPONSE, request } from "./test-chart";

const FINANCE = "019b0000-0000-7000-8000-0000000000f1";
const OWNER = "019b0000-0000-7000-8000-0000000000f2";
const NO_ROLE = "019b0000-0000-7000-8000-0000000000f3";

/* The roles of each user of the test, by the user's id. */
const ROLES = new Map<string, string[]>([
  [FINANCE, ["finance"]],
  [OWNER, ["finance", "owner"]],
]);

/*
 * A stand-in for the function of `@elements/auth` the README's example
 * calls, because this package imports no other catalog package. It reads
 * the signed-in user from the session as auth does: an AuthError with
 * nobody signed in, and a ForbiddenError for a user without every role.
 */
const auth = {
  requireRoles(roles: string[]): { id: string; roles: string[] } {
    const id = session.userId();
    const held = ROLES.get(id) ?? [];

    if (!roles.every((role) => held.includes(role))) {
      throw new ForbiddenError();
    }

    return { id, roles: held };
  },
};

/* The function of the README's Setup section, written here as the README prints it, so the build type checks it. */
export function authorizeLedger(action: AccountingLedgerAction): boolean {
  switch (action) {
    case AccountingLedgerAction.Read:
    case AccountingLedgerAction.Post:
    case AccountingLedgerAction.Approve:
    case AccountingLedgerAction.ManageRules:
    case AccountingLedgerAction.Verify:
      auth.requireRoles(["finance"]);

      return true;

    case AccountingLedgerAction.ManageAccounts:
    case AccountingLedgerAction.Close:
      auth.requireRoles(["finance", "owner"]);

      return true;

    default:
      return false;
  }
}

/* The configure call of the README's Setup section. */
function configureAsTheReadmeDoes(): void {
  configure({}, {
    authorize: authorizeLedger,
  });
}

/* The class of what the call throws, or null when it throws nothing. */
async function thrownClass(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return (error as Error).constructor;
  }

  return null;
}

const ACTIONS = [
  AccountingLedgerAction.Read,
  AccountingLedgerAction.Post,
  AccountingLedgerAction.ManageAccounts,
  AccountingLedgerAction.Approve,
  AccountingLedgerAction.ManageRules,
  AccountingLedgerAction.Verify,
  AccountingLedgerAction.Close,
];

/* The two actions the example keeps for an owner. */
const OWNERS = [AccountingLedgerAction.ManageAccounts, AccountingLedgerAction.Close];

test("the readme's authorize example", () => {
  test("refuses nobody signed in, for every action", async () => {
    configureAsTheReadmeDoes();

    equal(await thrownClass(() => accountsLoad(request(), RESPONSE)), AuthError);
    equal(await thrownClass(() => ledger.createTransaction("2026-12-14")), AuthError);

    for (const action of ACTIONS) {
      equal([action, await thrownClass(() => authorizeLedger(action))], [action, AuthError]);
    }
  });

  test("refuses a signed-in user with no role, for every action", async () => {
    configureAsTheReadmeDoes();
    session.login(NO_ROLE);

    equal(await thrownClass(() => accountsLoad(request(), RESPONSE)), ForbiddenError);
    equal(await thrownClass(() => ledger.createTransaction("2026-12-14")), ForbiddenError);

    for (const action of ACTIONS) {
      equal([action, await thrownClass(() => authorizeLedger(action))], [action, ForbiddenError]);
    }
  });

  test("allows the finance role the books, and keeps the chart and the close for an owner", async () => {
    configureAsTheReadmeDoes();
    session.login(FINANCE);

    equal(await thrownClass(() => accountsLoad(request(), RESPONSE)), null);
    equal(await thrownClass(() => ledger.createTransaction("2026-12-14")), null);
    equal(await thrownClass(() => ledger.closeBooksThrough("2020-01-31")), ForbiddenError);
    equal(await thrownClass(() => ledger.saveChart([])), ForbiddenError);

    for (const action of ACTIONS) {
      equal([action, await thrownClass(() => authorizeLedger(action))], [action, OWNERS.includes(action) ? ForbiddenError : null]);
    }

    session.login(OWNER);

    for (const action of ACTIONS) {
      equal([action, authorizeLedger(action)], [action, true]);
    }

    equal(await thrownClass(() => ledger.saveChart([])), null);
  });

  test("refuses an action it does not name", () => {
    session.login(OWNER);

    equal(authorizeLedger(99 as AccountingLedgerAction), false);
  });
});
