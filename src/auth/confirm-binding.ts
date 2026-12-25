/**
 * Whether a folder really holds the repo its record names, noted once in `bound_by`.
 *
 * A record made from the folder's own Git remote (`origin`) proves little: a copied folder brings its `.git/config` along. So the
 * repo itself is asked, through the scratch transport, which reads none of the folder's settings: the folder is confirmed when its
 * main has the newest commit IdeaSpaces has for that id.
 */
import { openSpaceTransport, type SpaceTransport } from "../space-transport.js";
import { isHostAuth } from "./credentials.js";
import type { ApiConfig } from "./api.js";
import { findSpaceFor, isConfirmed, isHostedSpaceRecord, saveSpace } from "./spaces.js";

/** After a pull or a push. Best effort: a folder that can't be confirmed keeps its record as it was, and the command its answer. */
export function confirmBinding(dir: string, by: "pull" | "push", config: ApiConfig | null): void {
  // The app keeps its own record of what it synced, and this one is the terminal's.
  if (!config || isHostAuth()) return;
  let transport: SpaceTransport | undefined;
  try {
    const record = findSpaceFor(dir);
    if (!record || !isHostedSpaceRecord(record) || !record.root_node_id || isConfirmed(record)) return;
    transport = openSpaceTransport(dir);
    const { there } = transport.peek({ signIn: config, expect: record.root_node_id });
    if (there !== null && transport.contains(there, transport.head)) saveSpace(dir, { ...record, bound_by: by });
  } catch {
    // Not confirmed: offline, another branch, no identity saved in the folder, or a registry that can't be written.
  } finally {
    transport?.close();
  }
}
