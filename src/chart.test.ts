import { test, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { saveChart } from "./services";

const CHART = [
  { code: "1010", name: "Checking", kind: "asset" as const },
  { code: "6120", name: "Cloud Hosting", kind: "expense" as const },
];

test("saveChart", () => {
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
    configure({}, { authorize: () => {} });

    equal(saveChart(CHART).map((account) => account.code).join(", "), "1010, 6120");
  });

  test("saving again renames an account and adds none", () => {
    configure({}, { authorize: () => {} });
    saveChart(CHART);

    const chart = saveChart([{ code: "1010", name: "Wells Fargo Checking", kind: "asset" }]);

    equal(chart.length, 2);
    equal(chart[0].name, "Wells Fargo Checking");
  });

  test("a code used twice saves nothing", () => {
    configure({}, { authorize: () => {} });

    throws(() => saveChart([...CHART, { code: "1010", name: "Savings", kind: "asset" }]));
    equal(saveChart([]).length, 0);
  });
});
