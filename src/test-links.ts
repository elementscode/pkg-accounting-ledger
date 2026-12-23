/**
 * The links the tests pass to every page and template: one address for each
 * page an app routes, under a path no package code names, so a test can
 * tell a link that came from `links` from one built anywhere else.
 */
export const LINKS = {
  journal: "/app-routes/journal",
  statements: "/app-routes/statements",
  equation: "/app-routes/equation",
  accounts: "/app-routes/chart",
  review: "/app-routes/review",
  rules: "/app-routes/rules",
  account: (code: string): string => `/app-routes/chart/${code}`,
  transaction: (reference: string): string => `/app-routes/tx/${reference}`,
};

/** Every address a rendered page links to, in the order of the page. */
export function hrefsOf(page: string): string[] {
  return [...page.matchAll(/href=["']([^"']*)["']/g)].map((match) => {
    return match[1].replace(/&amp;/g, "&");
  });
}

/**
 * The links of a rendered page that are not a query on the page itself and
 * do not start with an address of LINKS or with `back`, the address the
 * page was asked for. A page that builds no link of its own has none.
 */
export function strayLinks(page: string, back: string = ""): string[] {
  return hrefsOf(page).filter((href) => {
    if (href.startsWith("?") || href.startsWith("#")) {
      return false;
    }

    if (back !== "" && href.startsWith(back)) {
      return false;
    }

    return !href.startsWith("/app-routes/");
  });
}