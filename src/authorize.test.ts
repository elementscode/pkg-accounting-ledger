import { ForbiddenError, Request, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { approveAtOrAbove, approveImport, approveImports, deleteRule, saveRule } from "./imports";
import { JournalLine, LedgerAction, Transaction } from "./models";
import {
  accountPage,
  accountsPage,
  comparePage,
  journalPage,
  overviewPage,
  reviewPage,
  rulesPage,
  statementsPage,
  transactionPage,
} from "./pages";
import { createTransaction, journal, saveAccount, saveChart, saveTransaction } from "./services";

const NO_ID = "00000000-0000-4000-8000-000000000000";

/* A request with no params and no query. A refused page function throws
   before it reads either. */
const REQUEST = { params: {}, query: {} } as unknown as Request;

const TRANSACTION: Transaction = { id: NO_ID, reference: "TX-0001", postedOn: "2026-12-18", memo: "Stripe sale" };

const LINE: JournalLine = {
  id: NO_ID,
  transactionId: NO_ID,
  reference: "",
  postedOn: "2026-12-18",
  memo: "Stripe sale",
  accountId: NO_ID,
  debitCents: 5000,
  creditCents: 0,
  createdAt: new Date(),
};

const ACTIONS = [
  LedgerAction.Read,
  LedgerAction.Post,
  LedgerAction.ManageAccounts,
  LedgerAction.Approve,
  LedgerAction.ManageRules,
];

/* Every function a browser can reach, under the action it passes to the
   authorize hook. */
const GUARDED: Record<LedgerAction, Record<string, () => unknown>> = {
  [LedgerAction.Read]: {
    overviewPage: () => overviewPage(REQUEST),
    journalPage: () => journalPage(REQUEST),
    transactionPage: () => transactionPage(REQUEST),
    accountsPage: () => accountsPage(REQUEST),
    accountPage: () => accountPage(REQUEST),
    statementsPage: () => statementsPage(REQUEST),
    comparePage: () => comparePage(REQUEST),
    reviewPage: () => reviewPage(REQUEST),
    rulesPage: () => rulesPage(REQUEST),
  },

  [LedgerAction.Post]: {
    createTransaction: () => createTransaction(),
    saveTransaction: () => saveTransaction(TRANSACTION),
    "journal insert": () => journal.view().insert(LINE),
    "journal update": () => journal.view().update(LINE),
    "journal delete": () => journal.view().delete(LINE),
  },

  [LedgerAction.ManageAccounts]: {
    saveAccount: () => saveAccount({ code: "6120", name: "Cloud Hosting", kind: "expense" }),
    saveChart: () => saveChart([]),
  },

  [LedgerAction.Approve]: {
    approveImport: () => approveImport(NO_ID),
    approveImports: () => approveImports([]),
    approveAtOrAbove: () => approveAtOrAbove(0.9),
  },

  [LedgerAction.ManageRules]: {
    saveRule: () => saveRule({ pattern: "AWS", accountId: NO_ID }),
    deleteRule: () => deleteRule(NO_ID),
  },
};

/* One call of each action that returns when the hook allows it. */
const ALLOWED: Record<LedgerAction, () => unknown> = {
  [LedgerAction.Read]: () => rulesPage(REQUEST),
  [LedgerAction.Post]: () => createTransaction(),
  [LedgerAction.ManageAccounts]: () => saveChart([]),
  [LedgerAction.Approve]: () => approveImports([]),
  [LedgerAction.ManageRules]: () => deleteRule(NO_ID),
};

/* Configures the ledger with a hook that refuses one action and allows the
   other four. */
function refuse(refused: LedgerAction): void {
  configure({}, {
    authorize: (action) => {
      if (action === refused) {
        throw new ForbiddenError(`refused ${LedgerAction[action]}`);
      }
    },
  });
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of another action. */
function refusesOnly(refused: LedgerAction): void {
  refuse(refused);

  for (const [name, call] of Object.entries(GUARDED[refused])) {
    const err = throws(call);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    equal(err.message, `refused ${LedgerAction[refused]}`);
  }

  for (const action of ACTIONS) {
    if (action !== refused) {
      ALLOWED[action]();
    }
  }
}

test("authorize", () => {
  test("a hook that refuses Read refuses every page function and nothing else", () => {
    refusesOnly(LedgerAction.Read);
  });

  test("a hook that refuses Post refuses the transaction rpcs and the journal writes and nothing else", () => {
    refusesOnly(LedgerAction.Post);
  });

  test("a hook that refuses ManageAccounts refuses saveAccount and saveChart and nothing else", () => {
    refusesOnly(LedgerAction.ManageAccounts);
  });

  test("a hook that refuses Approve refuses the three approve rpcs and nothing else", () => {
    refusesOnly(LedgerAction.Approve);
  });

  test("a hook that refuses ManageRules refuses saveRule and deleteRule and nothing else", () => {
    refusesOnly(LedgerAction.ManageRules);
  });

  test("with no hook, every function of every action refuses", () => {
    configure();

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }
  });

  test("a hook that takes no argument allows every action", () => {
    let asked = 0;

    configure({}, {
      authorize: () => {
        asked++;
      },
    });

    for (const action of ACTIONS) {
      ALLOWED[action]();
    }

    equal(asked, ACTIONS.length);
  });
});
