/**
 * What `threads new --link` may write as what a Thread is about (v24 4.13; Security's TA-A, msg_d0b277ce): the same allowlist
 * the app's engine applies before it calls the CLI (`aboutLinkOf`), so an agent calling the CLI directly gets no more than the
 * person's window does. A link names a thing and grants nothing, but another reader may render it as a link, so only these:
 *
 * - a web address, `http://` or `https://`, that `URL` parses, with a host and no user or password;
 * - a typed link to a Note, file or folder in a named root, `note:@<root>//<position>` (also `file:`, `folder:`), whose
 *   position has no empty, `.` or `..` part;
 * - a Repo, `repo:n_…`, or a hosted Thread, `thread:x_…`.
 *
 * Nothing with whitespace, a control character, a comma (the flag's list separator) or a character no address carries
 * unencoded (`"'<>\`\\{}|^`). The protocol keeps `about`'s type namespace open on purpose; this is the writer's policy.
 */
const UNSAFE = /[\s\x00-\x1f\x7f,"'<>`\\{}|^]/;
const POSITIONAL = /^(note|file|folder):@([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/\/(.+)$/;
const REPO = /^repo:n_[0-9a-f]{12,24}$/;
const HOSTED_THREAD = /^thread:x_[A-Za-z0-9_-]{1,64}$/;

/** Why this isn't a link `--link` writes, or undefined when it is. */
export function aboutLinkProblem(link: string): string | undefined {
  if (!link || link.length > 2000) return "it is empty or too long";
  if (UNSAFE.test(link)) return "it holds a space, a line break, a quote or another character no address carries";
  if (/^https?:\/\//i.test(link)) {
    let url: URL;
    try { url = new URL(link); } catch { return "it isn't a web address"; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "only http and https web addresses";
    if (!url.hostname) return "it names no host";
    if (url.username || url.password) return "a web address can't carry a user or a password";
    return undefined;
  }
  const at = POSITIONAL.exec(link);
  if (at) return at[3]!.split("/").some((part) => part === "" || part === "." || part === "..") ? "its position has an empty, . or .. part" : undefined;
  if (REPO.test(link) || HOSTED_THREAD.test(link)) return undefined;
  return "it isn't one of the links a Thread can be about";
}
