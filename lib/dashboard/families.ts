/**
 * The client families of the pilot. One data file: adding a family is one line here, nothing else changes.
 * Each family has an equal share of the one shared paper portfolio (share = book / number of families).
 * No personal names: the case gives none, so each point of contact is "Representative, Family NN".
 */
export interface Family {
  id: string; // two digits, used in the URL /family/<id>
  label: string;
  representative: string;
}

/** The office can grow to this many families with the same pipeline and the same pages. */
export const FAMILY_CAPACITY = 50;

const COUNT = 14;

export const FAMILIES: Family[] = Array.from({ length: COUNT }, (_, i) => {
  const id = String(i + 1).padStart(2, "0");
  return { id, label: `Family ${id}`, representative: `Representative, Family ${id}` };
});

/** Equal share of the book, in percent. */
export const FAMILY_SHARE_PCT = 100 / FAMILIES.length;

export function familyById(id: string): Family | undefined {
  return FAMILIES.find((f) => f.id === id);
}
