/**
 * Service grade values stay explore/fork/collaborate. People see copy for fork;
 * old spellings remain accepted, and JSON keeps the service's values.
 */
export type ShareGradeWord = "explore" | "fork" | "collaborate";

export const SHARE_GRADES: readonly ShareGradeWord[] = ["explore", "fork", "collaborate"];

/** Earlier words for the same three grades: the request verb's and the web's. */
const GRADE_ALIASES: Readonly<Record<string, ShareGradeWord>> = {
  viewer: "explore",
  copy: "fork",
  copying: "fork",
  "allow copying": "fork",
  "allow-copying": "fork",
  editor: "collaborate",
};

/** The grade a word names, or null for a word that names none. */
export function parseShareGrade(value: string): ShareGradeWord | null {
  const word = value.toLowerCase().trim();
  if ((SHARE_GRADES as readonly string[]).includes(word)) return word as ShareGradeWord;
  return Object.hasOwn(GRADE_ALIASES, word) ? GRADE_ALIASES[word] : null;
}

/** For help text: the three words, and the older ones that still mean them. */
export const SHARE_GRADE_HELP =
  "Grades: explore (read it), copy (read it and take an independent copy), " +
  "collaborate (read and edit it). The older words fork, viewer, copying and editor still work.";

/** Display wording only: service requests and JSON keep their existing values. */
export function shownShareGrade(grade: string | null | undefined): string | null | undefined {
  return grade === "fork" ? "copy" : grade;
}
