import { test, equal } from "@elements/app";
import { sourcesAndUsesFrom } from "./cash-sources";
import { Account, AccountKind } from "./models";
import { accountingDollars } from "./money";

const SALES: Account = { id: "sales", code: "4000", name: "Subscription Revenue", kind: AccountKind.Income };

const HOSTING: Account = { id: "hosting", code: "6100", name: "Hosting", kind: AccountKind.Expense };

test("how amounts and cash movements are worded", () => {
  test("an amount of nothing has no sign, whichever side it is on", () => {
    equal(accountingDollars(0), "$0.00");
    equal(accountingDollars(-0), "$0.00");
    equal(accountingDollars(-224500), "($2,245.00)");
  });

  test("cash paid back out of a revenue account is named as refunds among the uses", () => {
    const cameFrom = new Map([["sales", 91566500]]);
    const wentTo = new Map([["sales", 1007500], ["hosting", 662000]]);
    const cash = sourcesAndUsesFrom([SALES, HOSTING], cameFrom, wentTo, 0, undefined);

    equal(cash.sources.map((row) => row.label), ["Subscription Revenue"]);
    equal(cash.uses.map((row) => row.label), ["Subscription Revenue refunds", "Hosting"]);
  });
});
