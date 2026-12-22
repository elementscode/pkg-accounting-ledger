/* A date inside a description: 12/14, 12/14/26, 12-14-2026 or 2026-12-14. */
const DATE = /^(\d{1,2}[\/-]\d{1,2}([\/-]\d{2,4})?|\d{4}-\d{2}-\d{2})$/;

/* A word that only labels the number after it. */
const LABELS = ["REF", "REF#", "ID", "ID#", "CARD", "TRACE", "TRACE#", "CONF", "CONF#", "#", "NO", "NO.", "ON"];

/* A reference number, a card's last digits or a masked card: a run of three
   or more digits, with or without letters and marks around it, such as
   3785, #0042, XXXX3785, S584091823 or REF#12345. A word with fewer digits
   than three, such as "365" in a name, is rare enough to leave to the
   person, who sees the pattern before it is saved. */
function isReference(word: string): boolean {
  const digits = word.replace(/\D/g, "").length;

  if (digits >= 3) {
    return true;
  }

  return /^[xX*#]+\d*$/.test(word);
}

function isLabel(word: string): boolean {
  return LABELS.includes(word.toUpperCase());
}

/* The words with the reference numbers and their labels at the end removed. */
function withoutTrailingReferences(words: string[]): string[] {
  const kept = [...words];

  while (kept.length > 0) {
    const last = kept[kept.length - 1];

    if (!isReference(last) && !isLabel(last)) {
      break;
    }

    kept.pop();
  }

  return kept;
}

/**
 * The rule pattern for a description: the description with the dates, the
 * reference numbers at its end and the card digits removed, so the same
 * merchant matches next month. "AWS Monthly Bill 12/14 CARD 3785" gives
 * "AWS Monthly Bill". A date splits the description, and the last part that
 * still has words is the pattern, so "PURCHASE AUTHORIZED ON 12/14 GITHUB
 * INC S584091823 CARD 3785" gives "GITHUB INC". A description with nothing
 * left gives itself, trimmed.
 */
export function derivePattern(description: string): string {
  const words = description.trim().split(/\s+/).filter((word) => word !== "");
  const parts: string[][] = [[]];

  for (const word of words) {
    if (DATE.test(word)) {
      parts.push([]);
    } else {
      parts[parts.length - 1].push(word);
    }
  }

  for (let at = parts.length - 1; at >= 0; at--) {
    const kept = withoutTrailingReferences(parts[at]);

    if (kept.some((word) => /[a-zA-Z]{2,}/.test(word))) {
      return kept.join(" ");
    }
  }

  return description.trim();
}
