import {
  ACCOUNT_KINDS,
  Account,
  AccountKind,
  Back,
  JOURNAL_PAGE,
  JOURNAL_PAGE_SIZES,
  JournalFilter,
  JournalLine,
  JournalPlace,
  isBookDay,
  kindGroupName,
  risesWithDebit,
  toDay,
} from "./models";
import { isCash } from "./statements";

/* The words the kinds filter takes: each kind of account, and "cash" for the
   accounts that hold cash. */
const KINDS: string[] = [...ACCOUNT_KINDS, "cash"];

export function noFilter(): JournalFilter {
  return { account: "", kinds: [], from: "", to: "", search: "", back: "", backText: "", effect: false };
}

export function isFiltered(filter: JournalFilter): boolean {
  return filter.account !== ""
    || filter.kinds.length > 0
    || filter.from !== ""
    || filter.to !== ""
    || filter.search !== "";
}

function day(value: unknown): string {
  return isBookDay(value) ? value : "";
}

/** The filter a journal url asks for. A value it does not know is left out. */
export function parseFilter(query: Record<string, unknown>): JournalFilter {
  const kinds = String(query.kinds ?? "").split(",");

  const filter: JournalFilter = {
    account: /^\d{4}$/.test(String(query.account ?? "")) ? String(query.account) : "",
    kinds: kinds.filter((kind) => KINDS.includes(kind)),
    from: day(query.from),
    to: day(query.to),
    search: String(query.q ?? "").trim().slice(0, 100),
    back: ownPage(query.back),
    backText: backWords(query.backText),
    effect: query.effect === "1",
  };

  return filter;
}

/** The words of a link back that a query carries, cut to a short line. */
export function backWords(value: unknown): string {
  return String(value ?? "").trim().slice(0, 60);
}

/**
 * The address a request came on, with its query, which a page hands to the
 * links it draws as the way back to itself. The package builds no path: it
 * reads the one the browser asked for. It is "" for a request that has none.
 */
export function addressOf(req: { originalUrl?: string }): string {
  return ownPage(req.originalUrl);
}

/**
 * The address of a page at one of its headings, as a way back, or
 * undefined when the page's address is not known.
 */
export function backTo(here: string, text: string, heading: string = ""): Back | undefined {
  if (here === "") {
    return undefined;
  }

  return { href: heading === "" ? here : `${here}#${heading}`, text };
}

/**
 * The query that tells the page of one transaction where it was opened
 * from, such as "?back=%2Fledger%2Fjournal&backText=Journal", or "" with no
 * way back. A link is the transaction's address from the page's `links`
 * followed by this.
 */
export function transactionQuery(back?: Back): string {
  if (!back || back.href === "") {
    return "";
  }

  return `?${backParts(back.href, back.text).join("&")}`;
}

function backParts(back: string, text: string): string[] {
  const parts = [`back=${encodeURIComponent(back)}`];

  if (text !== "") {
    parts.push(`backText=${encodeURIComponent(text)}`);
  }

  return parts;
}

/**
 * The page to go back to is a path of this app. An address of another site
 * is never followed.
 */
export function ownPage(value: unknown): string {
  const path = String(value ?? "");

  if (!isOwnPath(path)) {
    return "";
  }

  // The address is read once more as a browser would read it decoded, so
  // "/%09/evil.example" and "/%2Fevil.example" are refused too. Text that
  // does not decode is no address of this app.
  try {
    return isOwnPath(decodeURIComponent(path)) ? path : "";
  } catch {
    return "";
  }
}

/* A path of this app starts with one "/" and then a letter, a digit, the
   start of a query or a heading, or nothing. A browser drops a tab and a
   line break from an address and reads "\" as "/", so "/\t/evil.example"
   and "/\evil.example" would both open another site: any other character
   after the first "/" is refused, and so is a "\" anywhere. */
function isOwnPath(path: string): boolean {
  return OWN_PATH.test(path) && !path.includes("\\");
}

const OWN_PATH = /^\/(?:[A-Za-z0-9?#]|$)/;

/**
 * The query that shows the entries of a filter on the journal page, such as
 * "?account=1000&from=2026-01-01", or "" for a filter that narrows nothing.
 * On the journal page it is a link by itself, which the browser reads
 * against the address it is on. From another page a link is the journal's
 * address from that page's `links` followed by this.
 */
export function journalQuery(filter: Partial<JournalFilter>, place?: JournalPlace): string {
  const parts: string[] = [];

  if (filter.account) {
    parts.push(`account=${filter.account}`);
  }

  if (filter.kinds && filter.kinds.length > 0) {
    parts.push(`kinds=${filter.kinds.join(",")}`);
  }

  if (filter.from) {
    parts.push(`from=${filter.from}`);
  }

  if (filter.to) {
    parts.push(`to=${filter.to}`);
  }

  if (filter.search) {
    parts.push(`q=${encodeURIComponent(filter.search)}`);
  }

  if (filter.back) {
    parts.push(...backParts(filter.back, filter.backText ?? ""));
  }

  if (filter.effect) {
    parts.push("effect=1");
  }

  if (place && place.page > 0) {
    parts.push(`page=${place.page + 1}`);
  }

  if (place && place.size !== JOURNAL_PAGE) {
    parts.push(`size=${place.size}`);
  }

  if (parts.length === 0) {
    return "";
  }

  return `?${parts.join("&")}`;
}

/**
 * The place in the journal a journal url asks for. The page query counts
 * from 1, the newest entries, and size is how many entries a page holds. A
 * value it does not know is the first page, or a full page.
 */
export function parsePlace(query: Record<string, unknown>): JournalPlace {
  const page = Math.floor(Number(query.page ?? 1));
  const size = Number(query.size);

  return {
    page: Number.isFinite(page) && page > 1 ? page - 1 : 0,
    size: JOURNAL_PAGE_SIZES.includes(size) ? size : JOURNAL_PAGE,
  };
}

/** The last page a journal of some entries has, counted from 0. */
export function lastPage(entries: number, size: number): number {
  return Math.max(Math.ceil(entries / size) - 1, 0);
}

/**
 * The posted lines one page of the journal shows. The journal lists the
 * lines of the drafts first, so a page holds the drafts' lines that fall on
 * it and then posted lines. first is how many posted lines the pages before
 * it hold, and count is how many this page has room for.
 */
export function postedOnPage(place: JournalPlace, drafts: number): { first: number; count: number } {
  const start = place.page * place.size;
  const draftsHere = Math.min(Math.max(drafts - start, 0), place.size);

  return { first: Math.max(start - drafts, 0), count: place.size - draftsHere };
}

/** Newest day first, then by reference, a transaction's debits ahead of its credits: the order of the journal. */
export function byNewest(a: JournalLine, b: JournalLine): number {
  const days = toDay(b.postedOn).localeCompare(toDay(a.postedOn));

  if (days !== 0) {
    return days;
  }

  if (a.reference !== b.reference) {
    return a.reference < b.reference ? 1 : -1;
  }

  return a.creditCents - b.creditCents;
}

/**
 * The search a text typed into the journal's search box asks the server
 * for: the text as a journal url carries it, trimmed and at most 100
 * characters. last is the search the server was asked last, or null when
 * it has not been asked since the page loaded. Null when the text asks for
 * the search the server was asked last, so the entries shown are already
 * its answer.
 */
export function searchAsked(last: string | null, text: string): string | null {
  const asked = text.trim().slice(0, 100);

  if (asked === last) {
    return null;
  }

  return asked;
}

function wantsAccount(filter: JournalFilter, account: Account): boolean {
  if (filter.account !== "") {
    return account.code === filter.account;
  }

  if (filter.kinds.length === 0) {
    return true;
  }

  if (filter.kinds.includes("cash") && isCash(account)) {
    return true;
  }

  return filter.kinds.includes(account.kind);
}

/** The accounts a filter shows. */
export function filteredAccounts(accounts: Account[], filter: JournalFilter): Account[] {
  return accounts.filter((account) => wantsAccount(filter, account));
}

/** The lines a filter shows. */
export function filteredLines(accounts: Account[], lines: JournalLine[], filter: JournalFilter): JournalLine[] {
  if (!isFiltered(filter)) {
    return lines;
  }

  const wanted = new Set(filteredAccounts(accounts, filter).map((account) => account.id));
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const search = filter.search.toLowerCase();

  return lines.filter((line) => {
    const posted = toDay(line.postedOn);
    const text = `${line.memo} ${line.reference} ${names.get(line.accountId) ?? ""}`.toLowerCase();

    if (search !== "" && !text.includes(search)) {
      return false;
    }

    if (filter.from !== "" && posted < filter.from) {
      return false;
    }

    if (filter.to !== "" && posted > filter.to) {
      return false;
    }

    return wanted.has(line.accountId);
  });
}

/**
 * The total of the lines a filter shows, in cents, the way the statements
 * add them up. Accounts that go up with a debit, such as cash or costs
 * alone, total debits less credits. Any other set totals credits less
 * debits, so income with costs gives net income.
 */
export function filteredTotalCents(accounts: Account[], lines: JournalLine[], filter: JournalFilter): number {
  const shown = filteredAccounts(accounts, filter);
  const debits = filteredLines(accounts, lines, filter).reduce((sum, line) => {
    return sum + line.debitCents - line.creditCents;
  }, 0);

  if (shown.length > 0 && shown.every((account) => risesWithDebit(account.kind))) {
    return debits;
  }

  return -debits;
}

/* A word of the kinds filter as a reader names it: "Assets", or "Cash" for
   the accounts that hold cash. */
function kindWord(kind: string): string {
  if (kind === "cash") {
    return "Cash";
  }

  return kindGroupName(kind as AccountKind);
}

/** What a filter shows, in words: "License Subscriptions", or "Revenue, cost of sales". */
export function filterSubject(accounts: Account[], filter: JournalFilter): string {
  if (filter.account !== "") {
    return accounts.find((account) => account.code === filter.account)?.name ?? "No such account";
  }

  if (filter.kinds.length === 0) {
    return "Every account";
  }

  const names = filter.kinds.map((kind) => kindWord(kind).toLowerCase()).join(", ");

  return names.charAt(0).toUpperCase() + names.slice(1);
}

/** One choice of what the journal shows: every account, a group, or one account. */
export interface SubjectOption {
  value: string;
  label: string;
  group?: string;
}

/* The groups the statements use: cash, each kind of account, and the three
   kinds that make up net income. */
const GROUPS: [string, string][] = [
  ["kinds:cash", kindWord("cash")],
  ...ACCOUNT_KINDS.map((kind): [string, string] => [`kinds:${kind}`, kindWord(kind)]),
  ["kinds:income,cogs,expense", "Net income"],
];

/**
 * The subject of a filter as one value: "" for every account, "account:4000"
 * for one account, "kinds:income,cogs" for kinds of account.
 */
export function subjectOf(filter: JournalFilter): string {
  if (filter.account !== "") {
    return `account:${filter.account}`;
  }

  if (filter.kinds.length > 0) {
    return `kinds:${filter.kinds.join(",")}`;
  }

  return "";
}

/** Sets the account or the kinds of a filter from a subject value. */
export function setSubject(filter: JournalFilter, subject: string): void {
  filter.account = "";
  filter.kinds = [];

  if (subject.startsWith("account:")) {
    filter.account = subject.slice("account:".length);
  }

  if (subject.startsWith("kinds:")) {
    filter.kinds = subject.slice("kinds:".length).split(",");
  }
}

/**
 * The subjects to choose from: every account, the groups the statements use,
 * then each account. A filter a link set that is none of those, such as two
 * kinds together, is listed too, so the select can show it.
 */
export function subjectOptions(accounts: Account[], filter: JournalFilter): SubjectOption[] {
  const options: SubjectOption[] = [{ value: "", label: "Every account" }];

  for (const [value, label] of GROUPS) {
    options.push({ value, label, group: "Groups" });
  }

  for (const account of accounts) {
    options.push({ value: `account:${account.code}`, label: account.name, group: "Accounts" });
  }

  const current = subjectOf(filter);

  if (!options.some((option) => option.value === current)) {
    options.push({ value: current, label: filterSubject(accounts, filter), group: "Groups" });
  }

  return options;
}
