/**
 * The Space a folder is, as it signs and is asked: `agent:<its root id>` and its own name (W3, 2026-12-25). The same policy as the
 * app's `space-writer.ts`, so both write one address for one name.
 *
 * Only files on this computer say it: the folder's Agreement, which declares the id, and its Map. A post's word never does. An
 * agent's folder is that agent, never a Space, and a folder with no id of its own is none: nothing is made up for it.
 */
import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { agreementName, nameKey } from "./writer-identity.js";

export interface SpaceIdentity { folder: string; name: string; address: string }

/** What a scaffold calls a Space it hasn't been told the name of. A real name when nothing else gives one: Home's is Home. */
const SCAFFOLD_NAME = "Home";
const READ_MAX = 1024 * 1024;

function frontmatterOf(path: string): Record<string, unknown> | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > READ_MAX) return undefined;
    return (parseFrontmatter(readFileSync(path, "utf8")) ?? undefined) as Record<string, unknown> | undefined;
  } catch { return undefined; }
}
const oneLine = (value: unknown): string | undefined => {
  const name = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim() : "";
  return name ? [...name].slice(0, 120).join("") : undefined;
};

/** The Space this folder is, by its own Agreement; undefined for an agent's folder, or one that declares no id. */
export function spaceAt(folder: string): SpaceIdentity | undefined {
  const agreement = frontmatterOf(join(folder, "_agent", "agreement.md"));
  if (!agreement || (typeof agreement.agreement === "string" && agreement.agreement.startsWith("agent:"))) return undefined;
  if (typeof agreement.root_node_id !== "string" || !/^n_[0-9a-f]{24}$/.test(agreement.root_node_id)) return undefined;
  const map = frontmatterOf(join(folder, "home.map.md")) ?? frontmatterOf(join(folder, "maps", "home.map.md"));
  const names = [oneLine(map?.name), oneLine(typeof agreement.name === "string" ? agreementName(agreement.name) : undefined)].filter((name) => name !== undefined);
  return { folder, address: `agent:${agreement.root_node_id}`, name: names.find((name) => name !== SCAFFOLD_NAME) ?? names[0] ?? basename(folder) };
}

/** The Spaces a folder is in, nearest first: its own, then each one that one is kept in, as a Space is kept in Home. */
export function spacesAround(folder: string): SpaceIdentity[] {
  const found: SpaceIdentity[] = [];
  for (let at = folder; ; at = dirname(at)) {
    const space = spaceAt(at);
    if (space && !found.some((one) => one.address === space.address)) found.push(space);
    if (dirname(at) === at) return found;
  }
}

/** Whether a typed name is this Space's: its name, or that name with "Space" after it, as one named like the person signs. */
export const isSpaceName = (space: Pick<SpaceIdentity, "name">, typed: string): boolean =>
  [space.name, `${space.name} Space`].some((name) => nameKey(name) === nameKey(typed));
