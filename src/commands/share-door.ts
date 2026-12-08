import { ApiStatusError, getDoorItemName, getDoorStory, openContentDoor } from "../auth/api.js";
import { hostedConfig } from "../auth/credentials.js";
import type { Output } from "../output.js";
import { NODE_ID } from "./thread-flags.js";

const undo = "The person can shut the door in the Share card.";
const keeps = "Shutting the door stops new knocks and takes back access from everyone let in through it. Shares given directly stay. It can't take back what was already seen or copied.";

export async function shareDoor(args: string[], flags: Record<string, unknown>, output: Output) {
  const [action, item] = args;
  if (action !== "open" || args.length !== 2 || !NODE_ID.test(item) || Object.keys(flags).length) {
    output.error("Usage: ideaspaces share door open <item_node_id>. Shutting stays in the Share card.");
    return 1;
  }
  const config = hostedConfig("Opening a content door");
  const name = await getDoorItemName(config, item);
  let publicName: string | null = null;
  try {
    const story = await getDoorStory(config, item);
    if (story.target_id !== item) throw new Error("The service returned a different item's preview.");
    if (story.story_line && story.title) publicName = story.title;
  } catch (err) {
    if (!(err instanceof ApiStatusError && err.status === 404)) throw err;
  }
  const result = await openContentDoor(config, item);
  if (result?.target_id !== item || result.open !== true) throw new Error("Opening the door was not confirmed. Check the Share card.");
  const visible = publicName ? "People signed in with its link now see its public name and one line, and can knock." : "People signed in with its link see the owner's public label and ‘Shared privately’, and can knock. The item's private name is not shown.";
  output.result({ item, name, door: "open", public_name: publicName, shows: publicName ? "name_and_line" : "owner_default", undo, keeps }, `${JSON.stringify(name)}: door open. ${visible}\n${undo}\n${keeps}`);
  return 0;
}
