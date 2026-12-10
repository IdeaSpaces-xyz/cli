import { answerContentKnock, ApiStatusError, listContentKnocks } from "../auth/api.js";
import type { Output } from "../output.js";

type Config = Parameters<typeof listContentKnocks>[0];
export const knockId = /^x_[0-9a-f]{32}$/;

export async function readKnocks(config: Config) {
  const { knocks, incomplete } = await listContentKnocks(config);
  return { incomplete: incomplete === true, knocks: knocks.map(row => {
    if (!knockId.test(row.knock_thread_id)) throw new Error("Invalid knock identifier.");
    const email = row.knocker.email;
    function text(value: unknown) {
      if (typeof value !== "string") return null;
      // Do not let a copied address or terminal control escape through a text field.
      const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
      return (email ? clean.split(email).join("[redacted]") : clean).replace(/[^\s@]+@[^\s@]+\.[^\s@]+/gu, "[redacted]");
    }
    return { id: row.knock_thread_id, kind: "content_knock", other_peoples_text: {
      handle: text(row.knocker.handle), message: [...(text(row.message) ?? "")].slice(0, 500).join(""),
      claimed_agent_label: text(row.claimed_agent_label),
    } };
  }) };
}

export async function answerKnock(config: Config, id: string, act: "let-in" | "decline" | "undo", output: Output) {
  try {
    await answerContentKnock(config, id, act);
  } catch (error) {
    if (error instanceof ApiStatusError && error.status === 403) {
      const where = "Open the item's People view on the web or in IdeaSpaces Desktop.";
      output.result({ reason: "person_press", where }, `Not done: this decision needs the person's press. ${where}`);
    } else output.error("The knock decision was not confirmed. Check the list before trying again.");
    return 1;
  }
  const said = act === "let-in" ? "Let in. The person can take this back in the Share card." : act === "decline" ? `Declined. To undo, use ideaspaces request undo ${id}.` : `Decline undone; the knock is waiting again. To decline, use ideaspaces request deny ${id}.`;
  output.result({ id, said }, said);
  return 0;
}
