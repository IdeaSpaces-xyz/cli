/**
 * What an HTML page or a stylesheet names: what it loads, what it links to, and the parts a link can land on.
 *
 * Read as text: nothing is run and nothing is fetched, so an address a script puts together isn't here. The page
 * may be anyone's, so each step moves forward through the text and none starts over.
 */

export interface PageNames {
  loads: string[];
  links: string[];
  /** Every `id`, and every `name` on a link. */
  parts: Set<string>;
  /** The text of each script written in the page. */
  scripts: string[];
  /** The page sets its own `<base href>`, which changes what every address in it means. */
  base: boolean;
}

const LOADS: Record<string, string[]> = {
  script: ["src"], img: ["src"], source: ["src"], video: ["src", "poster"], audio: ["src"], track: ["src"], iframe: ["src"],
  frame: ["src"], embed: ["src"], object: ["data"], input: ["src"], body: ["background"],
  image: ["href", "xlink:href"], use: ["href", "xlink:href"], feimage: ["href", "xlink:href"],
};
/** A `<link>` with one of these makes the browser fetch it, or at least call its address. */
const LINK_LOADS = new Set(["stylesheet", "icon", "apple-touch-icon", "mask-icon", "preload", "modulepreload", "prefetch", "manifest", "preconnect", "dns-prefetch"]);
/** Their content is text up to their closing tag, never tags. */
const RAW = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);

const isSpace = (c: string): boolean => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";
const NAMED: Record<string, string> = { amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">" };

function decode(value: string): string {
  return value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()]!;
    const point = dec ? Number(dec) : parseInt(hex!, 16);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

const fromSet = (srcset: string): string[] => srcset.split(/,\s/).map((part) => part.trim().split(/\s/)[0]!.replace(/,$/, "")).filter(Boolean);

export function cssLoads(css: string): string[] {
  let text = "";
  for (let at = 0; at < css.length;) {
    const open = css.indexOf("/*", at);
    text += css.slice(at, open < 0 ? undefined : open);
    const close = open < 0 ? -1 : css.indexOf("*/", open + 2);
    if (close < 0) break;
    at = close + 2;
  }
  // Each part has a limit, so a stylesheet full of openings that never close can't make this slow.
  const names = /url\(\s{0,9}(?:"([^"\n]{0,2000})"|'([^'\n]{0,2000})'|([^)"'\s]{0,2000}))\s{0,9}\)|@import\s{1,9}(?:"([^"\n]{0,2000})"|'([^'\n]{0,2000})')/gi;
  return [...text.matchAll(names)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim()).filter(Boolean);
}

export function pageNames(html: string): PageNames {
  const loads: string[] = [];
  const links: string[] = [];
  const parts = new Set<string>();
  const scripts: string[] = [];
  let base = false;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      if (close < 0) break;
      at = close + 3;
      continue;
    }
    if (!/[a-z]/i.test(html[open + 1] ?? "")) { at = open + 1; continue; }
    let i = open + 1;
    while (i < html.length && !isSpace(html[i]!) && html[i] !== "/" && html[i] !== ">") i++;
    const tag = html.slice(open + 1, i).toLowerCase();
    const attributes = new Map<string, string>();
    while (i < html.length && html[i] !== ">") {
      if (isSpace(html[i]!) || html[i] === "/") { i++; continue; }
      const from = i++;
      while (i < html.length && !isSpace(html[i]!) && html[i] !== "/" && html[i] !== ">" && html[i] !== "=") i++;
      const name = html.slice(from, i).toLowerCase();
      while (i < html.length && isSpace(html[i]!)) i++;
      let value = "";
      if (html[i] === "=") {
        i++;
        while (i < html.length && isSpace(html[i]!)) i++;
        const quote = html[i];
        if (quote === "\"" || quote === "'") {
          const close = html.indexOf(quote, i + 1);
          value = html.slice(i + 1, close < 0 ? undefined : close);
          i = close < 0 ? html.length : close + 1;
        } else {
          const start = i;
          while (i < html.length && !isSpace(html[i]!) && html[i] !== ">") i++;
          value = html.slice(start, i);
        }
      }
      if (!attributes.has(name)) attributes.set(name, decode(value));
    }
    at = i + 1;

    const id = attributes.get("id");
    if (id) parts.add(id);
    const style = attributes.get("style");
    if (style) loads.push(...cssLoads(style));
    for (const name of LOADS[tag] ?? []) if (attributes.get(name)) loads.push(attributes.get(name)!);
    if (tag === "img" || tag === "source") loads.push(...fromSet(attributes.get("srcset") ?? ""));
    const href = attributes.get("href");
    if (tag === "base" && href) base = true;
    if (tag === "link" && href && (attributes.get("rel") ?? "").toLowerCase().split(/\s+/).some((rel) => LINK_LOADS.has(rel))) loads.push(href);
    if (tag === "a" || tag === "area") {
      if (href !== undefined) links.push(href);
      const name = attributes.get("name");
      if (name) parts.add(name);
    }
    if (RAW.has(tag)) {
      const close = new RegExp(`</${tag}`, "gi");
      close.lastIndex = at;
      const end = close.exec(html)?.index ?? html.length;
      if (tag === "style") loads.push(...cssLoads(html.slice(at, end)));
      if (tag === "script") scripts.push(html.slice(at, end));
      at = end;
    }
  }
  return { loads, links, parts, scripts, base };
}

/** Every text a script has between two quotes of one kind, however the quotes pair up: the names it could give a part. */
export function betweenQuotes(script: string): Set<string> {
  return new Set(["\"", "'", "`"].flatMap((quote) => script.split(quote).slice(1, -1)));
}

export type Points =
  /** Nothing to look for: a mail address, a script, data in the page itself. */
  | { to: "nothing" }
  | { to: "web" }
  /** A path on one computer, or one from the top of a site: neither is in this folder. */
  | { to: "computer" } | { to: "top" }
  /** Above the board's folder. */
  | { to: "outside" }
  | { to: "folder" }
  /** A file of the board, from its top; the page itself for a plain `#part`. */
  | { to: "file"; path: string; part: string };

/** Where an address on `page` points, from the board's top. Looks at nothing on disk. */
export function pointsTo(address: string, page: string): Points {
  const text = address.replace(/[\t\n\r]/g, "").trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") return { to: "web" };
  if (scheme === "file" || scheme?.length === 1) return { to: "computer" };
  if (scheme) return { to: "nothing" };
  const hash = text.indexOf("#");
  const plain = (value: string): string => { try { return decodeURIComponent(value); } catch { return value; } };
  const part = hash < 0 ? "" : plain(text.slice(hash + 1));
  const path = plain((hash < 0 ? text : text.slice(0, hash)).split("?")[0]!).replace(/\\/g, "/");
  if (!path) return { to: "file", path: page, part };
  if (path.startsWith("//")) return { to: "web" };
  if (path.startsWith("/")) return { to: "top" };
  const steps = page.split("/").slice(0, -1);
  for (const step of path.split("/")) {
    if (step === "..") { if (!steps.length) return { to: "outside" }; steps.pop(); }
    else if (step && step !== ".") steps.push(step);
  }
  if (/(?:^|\/)\.{0,2}$/.test(path)) return { to: "folder" };
  return { to: "file", path: steps.join("/").normalize("NFC"), part };
}
