/**
 * One set of level words for every sharing verb. A person reads Explore, Copy
 * and Collaborate; `--grade` takes `explore`, `copy` or `collaborate`. The
 * service's own values stay what they are: `--json` carries `explore`, `fork`
 * and `collaborate`, and `fork` still works as a `--grade` word. Earlier words
 * still parse, so a script or an agent that learned them keeps going; they are
 * no longer shown.
 */
export type ShareGradeWord = "explore" | "fork" | "collaborate";

export const SHARE_GRADES: readonly ShareGradeWord[] = ["explore", "fork", "collaborate"];

/** The words a person reads for each grade, the same on the web and in the Desktop. */
export const SHARE_GRADE_LABELS: Readonly<Record<ShareGradeWord, string>> = {
  explore: "Explore",
  fork: "Copy",
  collaborate: "Collaborate",
};

/** The word for a served grade; a grade this CLI doesn't know is shown as it came. */
export function shareGradeLabel(grade: string): string {
  return Object.hasOwn(SHARE_GRADE_LABELS, grade) ? SHARE_GRADE_LABELS[grade as ShareGradeWord] : grade;
}

/** The `--grade` words shown in usage lines. */
export const SHARE_GRADE_FLAG = "explore|copy|collaborate";

/** Other words for the same grades: `copy`, the shown word for `fork`, and earlier words, which still parse and are not shown. */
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

/** For help text: the three levels, and the words `--json` carries for them. */
export const SHARE_GRADE_HELP =
  "Levels: Explore (see it as it is now), Copy (take your own copy to change, without its earlier versions), " +
  "Collaborate (change it together). --grade takes explore, copy or collaborate; " +
  "--json carries the service's values explore, fork and collaborate.";

/** The refusal for a --grade word that names no level. */
export const INVALID_GRADE = "Invalid --grade: must be explore, copy or collaborate.";
