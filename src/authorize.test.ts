import { ForbiddenError, Request, Response, test, assert, equal, throws } from "@elements/app";
import { configure } from "./test-configure";
import { approveAtOrAbove, approveImport, approveImports, deleteRule, saveRule } from "./imports";
import { AccountKind, JournalLine, AccountingLedgerAction, Transaction, TransactionStatus } from "./models";
import accountLoad from "./pages/account";
import accountsLoad from "./pages/accounts";
import booksCheckLoad from "./pages/books-check";
import compareLoad from "./pages/compare";
import equationLoad from "./pages/equation";
import journalLoad from "./pages/journal";
import overviewLoad from "./pages/overview";
import reviewLoad from "./pages/review";
import rulesLoad from "./pages/rules";
import statementsLoad from "./pages/statements";
import transactionLoad from "./pages/transaction";
import { parseEquationFilter, refreshEquation } from "./equation";
import { noFilter } from "./filter";
import {
  closeBooksThrough,
  createTransaction,
  discardTransaction,
  journal,
  journalEntries,
  journalExport,
  journalPage,
  listAccounts,
  postTransaction,
  reenterTransaction,
  reopenBooksThrough,
  reverseTransaction,
  saveAccount,
  saveChart,
  saveTransaction,
} from "./services";
import { checkBooks } from "./verify";

const NO_ID = "00000000-0000-4000-8000-000000000000";

/* A request with no params and no query, and a response nothing reads. A
   refused load function throws before it reads either. */
const REQUEST = { params: {}, query: {} } as unknown as Request;

const RESPONSE = {} as unknown as Response;

const TRANSACTION: Transaction = {
  id: NO_ID,
  reference: "TX-0001",
  postedOn: "2026-12-18",
  memo: "Stripe sale",
  status: TransactionStatus.Draft,
  reverses: null,
  reversedBy: null,
};

const LINE: JournalLine = {
  id: NO_ID,
  transactionId: NO_ID,
  reference: "",
  postedOn: "2026-12-18",
  memo: "Stripe sale",
  status: TransactionStatus.Draft,
  accountId: NO_ID,
  debitCents: 5000,
  creditCents: 0,
  createdAt: new Date(),
};

const ACTIONS = [
  AccountingLedgerAction.Read,
  AccountingLedgerAction.Post,
  AccountingLedgerAction.ManageAccounts,
  AccountingLedgerAction.Approve,
  AccountingLedgerAction.ManageRules,
  AccountingLedgerAction.Verify,
  AccountingLedgerAction.Close,
];

/* Every function a browser can reach, under the action it passes to the
   authorize hook. */
const GUARDED: Record<AccountingLedgerAction, Record<string, () => unknown>> = {
  [AccountingLedgerAction.Read]: {
    "overview load": () => overviewLoad(REQUEST, RESPONSE),
    "journal load": () => journalLoad(REQUEST, RESPONSE),
    "equation load": () => equationLoad(REQUEST, RESPONSE),
    "transaction load": () => transactionLoad(REQUEST, RESPONSE),
    "accounts load": () => accountsLoad(REQUEST, RESPONSE),
    "account load": () => accountLoad(REQUEST, RESPONSE),
    "statements load": () => statementsLoad(REQUEST, RESPONSE),
    "compare load": () => compareLoad(REQUEST, RESPONSE),
    "review load": () => reviewLoad(REQUEST, RESPONSE),
    "rules load": () => rulesLoad(REQUEST, RESPONSE),
    journalPage: () => journalPage(noFilter(), 0, 10),
    journalExport: () => journalExport(noFilter()),
    refreshEquation: () => refreshEquation(parseEquationFilter({}, "2026-12-15"), true),
  },

  [AccountingLedgerAction.Post]: {
    createTransaction: () => createTransaction(),
    saveTransaction: () => saveTransaction(TRANSACTION),
    postTransaction: () => postTransaction(NO_ID),
    discardTransaction: () => discardTransaction(NO_ID),
    reverseTransaction: () => reverseTransaction(NO_ID),
    reenterTransaction: () => reenterTransaction(NO_ID),
    "journal insert": () => journal.view({ status: TransactionStatus.Draft }).insert(LINE),
    "journal update": () => journal.view({ status: TransactionStatus.Draft }).update(LINE),
    "journal delete": () => journal.view({ status: TransactionStatus.Draft }).delete(LINE),
  },

  [AccountingLedgerAction.ManageAccounts]: {
    saveAccount: () => saveAccount({ code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense }),
    saveChart: () => saveChart([]),
  },

  [AccountingLedgerAction.Approve]: {
    approveImport: () => approveImport(NO_ID),
    approveImports: () => approveImports([]),
    approveAtOrAbove: () => approveAtOrAbove(0.9),
  },

  [AccountingLedgerAction.ManageRules]: {
    saveRule: () => saveRule({ pattern: "AWS", accountId: NO_ID }),
    deleteRule: () => deleteRule(NO_ID),
  },

  [AccountingLedgerAction.Verify]: {
    "books check load": () => booksCheckLoad(REQUEST, RESPONSE),
    checkBooks: () => checkBooks(),
  },

  [AccountingLedgerAction.Close]: {
    closeBooksThrough: () => closeBooksThrough("2020-01-31"),
    reopenBooksThrough: () => reopenBooksThrough("2020-01-31"),
  },
};

/* One call of each action that returns when the hook allows it. */
const ALLOWED: Record<AccountingLedgerAction, () => unknown> = {
  [AccountingLedgerAction.Read]: () => rulesLoad(REQUEST, RESPONSE),
  [AccountingLedgerAction.Post]: () => createTransaction(),
  [AccountingLedgerAction.ManageAccounts]: () => saveAccount({ code: "6121", name: "Hosting", kind: AccountKind.Expense }),
  [AccountingLedgerAction.Approve]: () => approveImports([]),
  [AccountingLedgerAction.ManageRules]: () => deleteRule(NO_ID),
  [AccountingLedgerAction.Verify]: () => checkBooks(),
  [AccountingLedgerAction.Close]: () => reopenBooksThrough("2020-01-31"),
};

/* Configures the ledger with a hook that refuses one action and allows the
   others. */
function refuse(refused: AccountingLedgerAction): void {
  configure({}, {
    authorize: (action) => {
      if (action === refused) {
        throw new ForbiddenError(`refused ${AccountingLedgerAction[action]}`);
      }

      return true;
    },
  });
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of another action. */
function refusesOnly(refused: AccountingLedgerAction): void {
  refuse(refused);

  for (const [name, call] of Object.entries(GUARDED[refused])) {
    const err = throws(call);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    equal(err.message, `refused ${AccountingLedgerAction[refused]}`);
  }

  for (const action of ACTIONS) {
    if (action !== refused) {
      ALLOWED[action]();
    }
  }
}

test("authorize", () => {
  test("a hook that refuses Read refuses every page's load function and nothing else", () => {
    refusesOnly(AccountingLedgerAction.Read);
  });

  test("a hook that refuses Post refuses the transaction rpcs and the journal writes and nothing else", () => {
    refusesOnly(AccountingLedgerAction.Post);
  });

  test("a hook that refuses ManageAccounts refuses saveAccount and saveChart and nothing else", () => {
    refusesOnly(AccountingLedgerAction.ManageAccounts);
  });

  test("a hook that refuses Approve refuses the three approve rpcs and nothing else", () => {
    refusesOnly(AccountingLedgerAction.Approve);
  });

  test("a hook that refuses ManageRules refuses saveRule and deleteRule and nothing else", () => {
    refusesOnly(AccountingLedgerAction.ManageRules);
  });

  test("a hook that refuses Verify refuses the books check page and its rpc and nothing else", () => {
    refusesOnly(AccountingLedgerAction.Verify);
  });

  test("a hook that refuses Close refuses closing and reopening the books and nothing else", () => {
    refusesOnly(AccountingLedgerAction.Close);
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

        return true;
      },
    });

    for (const action of ACTIONS) {
      ALLOWED[action]();
    }

    equal(asked, ACTIONS.length);
  });

  test("a hook that returns nothing refuses every function of every action", () => {
    // An app written for the old rule, where not throwing allowed.
    configure({}, { authorize: (() => {}) as unknown as () => boolean });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }
  });

  test("an async hook that returns true allows every action", async () => {
    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    for (const action of ACTIONS) {
      await ALLOWED[action]();
    }
  });

  test("an async hook that returns false refuses every function of every action", async () => {
    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        let refused: unknown = null;

        try {
          await call();
        } catch (error) {
          refused = error;
        }

        assert(refused instanceof ForbiddenError, `${name} was not refused: ${refused}`);
      }
    }
  });

  test("an async hook that refuses after a wait refuses every function of every action, and nothing is written", async () => {
    configure({}, { authorize: () => true });

    const accountsBefore = listAccounts().length;
    const entriesBefore = journalEntries().length;

    // A hook that reads the user's roles from the database answers late.
    configure({}, {
      authorize: async (action) => {
        await Promise.resolve();

        throw new ForbiddenError(`refused ${AccountingLedgerAction[action]} after a wait`);
      },
    });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        let message = "";

        try {
          await call();
        } catch (error) {
          message = (error as Error).message;
        }

        assert(message === `refused ${AccountingLedgerAction[action]} after a wait`, `${name} was not refused: "${message}"`);
      }
    }

    equal(listAccounts().length, accountsBefore);
    equal(journalEntries().length, entriesBefore);
  });
});
