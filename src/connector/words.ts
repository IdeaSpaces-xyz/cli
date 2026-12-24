/** Text from a connector or a program, shown where a person reads our own lines beside it. */

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Colours and other terminal sequences gone, and any other character that moves or hides text written out as `\u{…}`. */
export function oneLine(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

/** A word as it is when it's a plain one; any other text quoted, on one line and short, so it can't pass for a line of ours. */
export const word = (text: string): string => (/^[a-z][a-z0-9_]{0,31}$/.test(text) ? text : `"${oneLine(text).slice(0, 40)}"`);
