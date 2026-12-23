import { test, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { AccountKind } from "./models";
import { saveChart } from "./services";

const CHART = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense },
];

import { joinTests } from "./test-books";

test("saveChart", () => {
  joinTests();

  test("it refuses when the app passed no authorize function", () => {
    configure();

    throws(() => saveChart(CHART));
  });

  test("it refuses when the app's authorize function throws", () => {
    configure({}, {
      authorize: () => {
        throw new Error("not allowed");
      },
    });

    throws(() => saveChart(CHART));
  });

  test("it saves every account and returns the chart", () => {
    configure({}, { authorize: () => true });

    equal(saveChart(CHART).map((account) => account.code).join(", "), "1010, 6120");
  });

  test("saving again renames an account and adds none", () => {
    configure({}, { authorize: () => true });
    saveChart(CHART);

    const chart = saveChart([{ code: "1010", name: "Wells Fargo Checking", kind: AccountKind.Asset }]);

    equal(chart.length, 2);
    equal(chart[0].name, "Wells Fargo Checking");
  });

  test("a code used twice saves nothing", () => {
    configure({}, { authorize: () => true });

    throws(() => saveChart([...CHART, { code: "1010", name: "Savings", kind: AccountKind.Asset }]));
    equal(saveChart([]).length, 0);
  });
});
