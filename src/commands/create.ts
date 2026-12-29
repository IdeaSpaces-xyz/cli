/**
 * `ideaspaces create [name]` — scaffold an ideaspace.
 *
 * Without name → operates on cwd (existing-content path).
 * With name → creates `./<name>/` (greenfield path).
 *
 * Auto-detects the target shape (greenfield, content-existing, code-repo,
 * old-shape, complete) and applies the right scaffold. Never overwrites
 * user content or existing CLAUDE.md / .gitignore — appends only.
 *
 * Scaffolds one contract file, `_agent/agreement.md`, under the knowledge
 * kind (default) or the agent kind (`--agent`), referencing that kind's public
 * Agreement Space; plus a short CLAUDE.md, .gitignore defaults, and
 * .gitattributes. The Agreement's sections are prompts the agent replaces in
 * conversation — create is the safe scaffold writer, not the conversation.
 * Shared scaffolds mint portable root identity into the Agreement before
 * login; a code repo's private gitignored contract remains unstamped.
 * `--foundation` writes the older foundation.md + guide.md shape for one more
 * release.
 *
 * Without `--yes`, prints the plan and exits 0 without applying. With
 * `--yes`, applies. Files are materialized first; git (init + initial commit)
 * is a best-effort finalize — a missing git binary or unconfigured identity
 * leaves a usable, unversioned local space rather than a partial abort.
 * The initial commit is scoped to the paths the scaffold wrote — anything
 * the user already had staged in an existing repo is left untouched.
 */

import { promises as fs } from "node:fs";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { folderFromName, freeFolder, knowledgeWhyAgreementMd, nameFromWhy, whyProblem } from "../local/space-from-why.js";
import { spawnSync } from "node:child_process";
import { join, resolve, relative, basename, sep } from "node:path";
import { createOutput } from "../output.js";
import { loadStoredCredentials } from "../auth/credentials.js";
import { fetchAuthMe } from "../auth/api.js";
import { identityEmail, identityName } from "../auth/identity.js";
import { gitAvailability, gitBinary, NEVER_GUESS, notSigned, signingIdentityMissing, withCallSettings } from "../git.js";
import { mintDeclaredRootIdentity } from "../root-identity.js";
import type { CommandDef } from "../types.js";
import {
  agentClaudeMd,
  agentContractTemplates,
  agreementClaudeMd,
  agreementContractTemplates,
  HOME_AGREEMENT_MD,
  HOME_CLAUDE_MD,
  HOME_FIRST_CONVERSATION_SKILL_MD,
  HOME_MAP_MD,
  isSafeAgentName,
  CLAUDE_MD,
  CONTRACT_TEMPLATES,
  GITATTRIBUTES,
  KIND_REFERENCES,
  PERSPECTIVES_README_MD,
  SKILLS_README_MD,
  gitignoreWithDefaults,
  type Kind,
} from "../templates/default.js";

/** Convention READMEs — written only by the Foundation scaffold. */
const CONVENTION_READMES: Record<string, string> = {
  skills: SKILLS_README_MD,
  perspectives: PERSPECTIVES_README_MD,
};

type ContractShape = "agreement" | "foundation";

/** Home's first-conversation procedure, beside its Agreement. */
const HOME_SKILL_PATH = join("_agent", "skills", "first-conversation.md");

type Shape = "greenfield" | "content-existing" | "code-repo" | "old-shape" | "complete";

interface Inspection {
  exists: boolean;
  isGitRepo: boolean;
  /**
   * Root of an enclosing git repo when the target will become a NEW nested
   * repo inside it — i.e. the target isn't itself that repo's root. Null
   * otherwise. Drives the "you're nesting a repo" notice; create still inits
   * an independent repo (the safe default), but says so instead of silently.
   */
  nestedInRepo: string | null;
  hasFoundation: boolean;
  hasAgreement: boolean;
  hasOldAgent: boolean;
  hasClaude: boolean;
  hasGitignore: boolean;
  hasCodeSignal: boolean;
  markdownCount: number;
}

const CODE_SIGNALS = [
  ".github",
  "package.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "Gemfile",
  "pom.xml",
];

const OLD_AGENT_FILES = ["always.md", "rules.md", "soul.md", "guidance.md"];

export const createCommand: CommandDef = {
  name: "create",
  description: "Create a repo set up for agents: _agent/agreement.md, CLAUDE.md and .gitignore defaults",
  usage: "ideaspaces create [name] [--yes] [--shared] [--agent] [--foundation] [--home [dir]] [--why <sentence>]",
  examples: [
    "ideaspaces create my-notes             # plan in ./my-notes/, exit without applying",
    "ideaspaces create my-notes --yes       # scaffold and commit",
    "ideaspaces create --yes                # scaffold in current directory",
    "ideaspaces create --yes --shared       # in a code repo, opt into shared (committed) _agent/",
    "ideaspaces create scribe --yes --agent # an agent: the folder IS the agent",
    "ideaspaces create --home ~/IdeaSpaces --yes  # scaffold Home: Agreement with three goal prompts, empty home.map.md, first-conversation skill",
    "ideaspaces create --yes --foundation   # the older foundation.md + guide.md shape (one more release)",
    "ideaspaces create --why \"Coastal housing research: notes, interviews, drafts\" --yes  # a Space from a sentence: ./coastal-housing-research, its why the sentence",
    "ideaspaces create --why=\"-- a sentence that starts with a dash\" --yes  # --why=… keeps any sentence one value, never a flag",
  ],
  async run(args, flags, global) {
    const output = createOutput(global);
    const homeMode = flags.home !== undefined;
    if (args[0] && typeof flags.home === "string" && flags.home.trim()) {
      output.error("Provide a target directory either as an argument or via --home <dir>, not both.");
      return 5;
    }
    // A Space from the person's sentence (space-from-why.ts): its why verbatim, its name the first words, its folder from them.
    const whyGiven = flags.why !== undefined;
    const why = typeof flags.why === "string" ? flags.why : "";
    if (whyGiven) {
      const problem = typeof flags.why === "string" ? whyProblem(why) : "--why needs the sentence that says what this Space is for.";
      if (problem) { output.error(`${problem} Nothing was made.`); return 5; }
      if (homeMode || flags.agent || flags.foundation) {
        output.error("--why makes a Space from a sentence; it can't be combined with --home, --agent or --foundation. Nothing was made.");
        return 5;
      }
    }
    const spaceName = whyGiven ? nameFromWhy(why) : undefined;
    let derived: string | undefined;
    if (whyGiven && !args[0]) {
      derived = freeFolder(process.cwd(), folderFromName(spaceName!));
      if (!derived) { output.error(`Every folder from \`${folderFromName(spaceName!)}\` to \`-99\` is taken here. Name the folder: \`ideaspaces create <folder> --why …\`. Nothing was made.`); return 5; }
    }
    const name = typeof flags.home === "string" && flags.home.trim() ? flags.home.trim() : args[0] ?? derived;
    const targetDir = name ? resolve(process.cwd(), name) : process.cwd();
    const apply = global.yes === true;
    const sharedFlag = Boolean(flags.shared);

    const inspection = await inspect(targetDir);
    const shape = detectShape(inspection);

    if (shape === "complete") {
      output.error(
        `${describeTarget(targetDir, name)} is already an ideaspace. Edit \`_agent/\` directly, or ask your agent to reflect on direction.`,
      );
      return 5;
    }
    if (shape === "old-shape") {
      output.error(
        `${describeTarget(targetDir, name)} has an \`_agent/\` in the legacy shape (always.md / rules.md / soul.md). Migration is not yet automated; move their content into \`_agent/agreement.md\` by hand.`,
      );
      return 5;
    }

    const agentMode = Boolean(flags.agent);
    if (agentMode && homeMode) {
      output.error("--home and --agent cannot be used together.");
      return 5;
    }
    if (homeMode && flags.foundation) {
      output.error("--home always uses an Agreement; --foundation cannot be combined with --home.");
      return 5;
    }
    if (homeMode && shape === "code-repo") {
      output.error(
        `${describeTarget(targetDir, name)} looks like a code repo. Home is a container space for your ideaspaces, not a codebase. Create it in a dedicated directory: \`ideaspaces create --home <dir>\`.`,
      );
      return 5;
    }
    if (agentMode && shape === "code-repo") {
      output.error(
        `${describeTarget(targetDir, name)} looks like a code repo. An agent is its own repo — the tree is the agent's memory, not a codebase. Create it in a fresh folder: \`ideaspaces create <name> --agent\`.`,
      );
      return 5;
    }

    const privateAgent = !homeMode && shape === "code-repo" && !sharedFlag;
    const agentName = name ?? basename(targetDir);
    if (agentMode && !isSafeAgentName(agentName)) {
      // The name lands verbatim in YAML frontmatter — refuse rather than escape.
      output.error(
        `Agent name \`${agentName}\` contains characters that don't survive the file's header (allowed: letters, digits, spaces, . _ -). ${name ? "Pick a simpler name." : "This directory's name isn't usable — pass a name: `ideaspaces create <name> --agent`."}`,
      );
      return 5;
    }
    const contractShape: ContractShape = flags.foundation ? "foundation" : "agreement";
    const kind: Kind = agentMode ? "agent" : "knowledge";
    const contract =
      homeMode
        ? { agreement: HOME_AGREEMENT_MD }
        : whyGiven
          ? { agreement: knowledgeWhyAgreementMd(spaceName!, why) }
        : contractShape === "agreement"
          ? agreementContractTemplates(kind, agentName)
          : agentMode
            ? agentContractTemplates(agentName)
            : CONTRACT_TEMPLATES;
    const claudeMd =
      homeMode
        ? HOME_CLAUDE_MD
        : whyGiven
          ? agreementClaudeMd("knowledge", spaceName!)
        : contractShape === "agreement"
          ? agreementClaudeMd(kind, agentName)
          : agentMode
            ? agentClaudeMd(agentName)
            : CLAUDE_MD;
    const existingHomeMap = homeMode && existsSync(join(targetDir, "home.map.md"));
    const plan = buildPlan({
      targetDir,
      name,
      shape,
      inspection,
      privateAgent,
      contract,
      contractShape,
      homeMode,
    });
    const foundationNote =
      contractShape === "foundation"
        ? "Note: `--foundation` writes the older foundation.md + guide.md shape. It goes away in a later release; new repos are formed as `_agent/agreement.md`."
        : undefined;

    if (!apply) {
      output.result(
        {
          target: targetDir,
          shape,
          home: homeMode,
          privateAgent,
          agent: agentMode,
          contract: contractShape,
          agreement_reference: contractShape === "agreement" ? KIND_REFERENCES[kind] : null,
          nestedInRepo: inspection.nestedInRepo,
          ...(spaceName !== undefined ? { name: spaceName } : {}),
          plan: plan.steps,
        },
        renderPlanText({
          targetDir,
          name,
          shape,
          privateAgent,
          plan,
          nestedInRepo: inspection.nestedInRepo,
          agentName: agentMode ? agentName : undefined,
          homeMode,
          existingHomeMap,
          foundationNote,
        }),
      );
      return 0;
    }

    let versioned: boolean;
    let gitNote: string | undefined;
    let unsigned: boolean | undefined;
    let committablePaths: string[];
    let rootNodeId: string | null;
    try {
      ({ versioned, gitNote, unsigned, commitPaths: committablePaths, rootNodeId } = await applyPlan({
        targetDir,
        inspection,
        privateAgent,
        contract,
        contractShape,
        claudeMd,
        homeMapMd: homeMode ? HOME_MAP_MD : undefined,
        homeSkillMd: homeMode ? HOME_FIRST_CONVERSATION_SKILL_MD : undefined,
      }));
    } catch (err) {
      // A genuine filesystem failure — the files themselves couldn't be written.
      output.error(`Scaffold failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }

    // A Space from a sentence made inside Home is its own repo: Home's Git leaves it out, so one `git add -A` in Home never takes it in.
    // Only with --why: a plain `create` in a Home is how the app makes its `settings` Space, whose ignore line and commit the app
    // writes itself (idea-explorer's settings_bridge.rs), and leaves Home's files to it.
    const homeIgnore = whyGiven && inspection.nestedInRepo ? leaveOutOfHome(inspection.nestedInRepo, targetDir) : null;
    const where = name ? `./${name}` : "this directory";
    const lines = [
      `Scaffolded ${homeMode ? "Home ideaspace" : describeTarget(targetDir, name)} (${homeMode ? existingHomeMap ? "existing home.map.md preserved" : "home with empty home.map.md" : agentMode ? `agent: ${agentName}` : shape}${privateAgent ? ", private _agent/" : ""}).`,
    ];
    if (inspection.nestedInRepo && homeIgnore === null) {
      lines.push(nestingNotice(targetDir, inspection.nestedInRepo));
    } else if (homeIgnore) {
      lines.push(homeIgnore === "committed" ? `Home's Git leaves ./${basename(targetDir)} out: added to its .gitignore and committed.`
        : homeIgnore === "already" ? `Home's Git already leaves ./${basename(targetDir)} out.`
        : `Home's Git leaves ./${basename(targetDir)} out: added to its .gitignore, not committed (${homeIgnore === "written-dirty" ? "the .gitignore had other changes" : "Home's repo can't commit here"}).`);
    }
    if (foundationNote) lines.push(foundationNote);
    if (rootNodeId) lines.push(`Repo identity: ${rootNodeId}`);
    if (!versioned && unsigned) {
      // Git is ready and the files are in place: only the name is missing, so no Git commands are offered.
      lines.push(`Working locally: the repo is made. ${gitNote}`);
    } else if (!versioned) {
      lines.push(
        `Working locally — no version history yet. ${gitNote ?? ""}`.trim(),
        `Once git is ready, from ${where}: \`git init -b main && git add ${committablePaths.join(" ")} && git commit -m "Initial ideaspace scaffold"\`.`,
      );
    }
    if (homeMode) {
      lines.push(
        `Next: open a session in ${where} — Home is scaffolded with an Agreement and ${existingHomeMap ? "your existing" : "an empty"} home.map.md as the curated Space Map. The Agreement's first three sections are prompts: the first conversation asks what this place is, what it holds and what it should accomplish (_agent/skills/first-conversation.md).`,
      );
    } else if (contractShape === "agreement") {
      lines.push(
        agentMode
          ? `Next: open a session in ${where} — the Agreement's sections are prompts. Draw out who ${agentName} is from real tasks and replace them.`
          : `Next: open a session in ${where} — the Agreement's sections are prompts. Draw out what this place is and how work goes here, and replace them.`,
      );
    } else {
      lines.push(
        agentMode
          ? `Next: open Claude Code in ${where} — the agent will read who ${agentName} is and help you shape its character in conversation.`
          : `Next: open Claude Code in ${where} — the agent will read foundation+guide and propose capturing purpose / now / next in conversation.`,
      );
    }
    if (versioned && loadStoredCredentials()) {
      lines.push(`When ready to host this remotely, run \`ideaspaces publish\` from inside ${where}.`);
    }
    output.result(
      {
        target: targetDir,
        shape,
        home: homeMode,
        privateAgent,
        agent: agentMode,
        contract: contractShape,
        agreement_reference: contractShape === "agreement" ? KIND_REFERENCES[kind] : null,
        scaffolded: true,
        ...(spaceName !== undefined ? { name: spaceName } : {}),
        home_ignore: homeIgnore,
        versioned,
        root_node_id: rootNodeId,
        identity_state: rootNodeId ? "local_only" : "unstamped_private",
      },
      lines.join("\n"),
    );
    return 0;
  },
};

async function inspect(targetDir: string): Promise<Inspection> {
  const nestedInRepo = enclosingRepoRoot(targetDir);
  if (!existsSync(targetDir)) {
    return {
      exists: false,
      isGitRepo: false,
      nestedInRepo,
      hasFoundation: false,
      hasAgreement: false,
      hasOldAgent: false,
      hasClaude: false,
      hasGitignore: false,
      hasCodeSignal: false,
      markdownCount: 0,
    };
  }
  const isGitRepo = existsSync(join(targetDir, ".git"));
  const hasClaude = existsSync(join(targetDir, "CLAUDE.md"));
  const hasGitignore = existsSync(join(targetDir, ".gitignore"));
  const agentDir = join(targetDir, "_agent");
  const hasFoundation = existsSync(join(agentDir, "foundation.md"));
  const hasAgreement = existsSync(join(agentDir, "agreement.md"));
  const hasOldAgent =
    existsSync(agentDir) &&
    OLD_AGENT_FILES.some((f) => existsSync(join(agentDir, f))) &&
    !hasFoundation &&
    !hasAgreement;

  let hasCodeSignal = false;
  for (const sig of CODE_SIGNALS) {
    if (existsSync(join(targetDir, sig))) {
      hasCodeSignal = true;
      break;
    }
  }

  let markdownCount = 0;
  try {
    const entries = await fs.readdir(targetDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".md")) markdownCount += 1;
    }
  } catch {
    // ignore
  }

  return {
    exists: true,
    isGitRepo,
    nestedInRepo,
    hasFoundation,
    hasAgreement,
    hasOldAgent,
    hasClaude,
    hasGitignore,
    hasCodeSignal,
    markdownCount,
  };
}

function detectShape(inspection: Inspection): Shape {
  if (!inspection.exists) return "greenfield";
  // Any root entrypoint is the whole contract. Never scaffold beside one —
  // that would mint a conflicting identity or leave two entrypoints in one
  // `_agent/`. A Foundation Space migrates by hand, not by re-running create.
  if (inspection.hasAgreement || inspection.hasFoundation) return "complete";
  if (inspection.hasOldAgent) return "old-shape";
  if (inspection.hasCodeSignal) return "code-repo";
  if (inspection.markdownCount > 0) return "content-existing";
  return "greenfield";
}

interface PlanStep {
  op: "mkdir" | "git-init" | "write" | "append" | "commit";
  path?: string;
  detail?: string;
}

interface Plan {
  steps: PlanStep[];
}

function buildPlan(opts: {
  targetDir: string;
  name?: string;
  shape: Shape;
  inspection: Inspection;
  privateAgent: boolean;
  contract: Record<string, string>;
  contractShape: ContractShape;
  homeMode?: boolean;
}): Plan {
  const { targetDir, name, inspection, privateAgent, contract, contractShape, homeMode } = opts;
  const steps: PlanStep[] = [];

  if (name && !inspection.exists) {
    steps.push({ op: "mkdir", path: targetDir });
  }
  if (!inspection.isGitRepo) {
    steps.push({ op: "git-init", path: targetDir });
  }

  for (const fileName of Object.keys(contract)) {
    steps.push({ op: "write", path: join(targetDir, "_agent", `${fileName}.md`) });
  }

  if (homeMode && !existsSync(join(targetDir, "home.map.md"))) {
    steps.push({ op: "write", path: join(targetDir, "home.map.md"), detail: "empty Space Map" });
  }
  if (homeMode && !existsSync(join(targetDir, HOME_SKILL_PATH))) {
    steps.push({ op: "write", path: join(targetDir, HOME_SKILL_PATH), detail: "first-conversation skill" });
  }

  if (contractShape === "foundation") {
    for (const dim of Object.keys(CONVENTION_READMES)) {
      steps.push({
        op: "write",
        path: join(targetDir, "_agent", dim, "README.md"),
        detail: "convention README",
      });
    }
  }

  const claudeFile = privateAgent ? "CLAUDE.local.md" : "CLAUDE.md";
  if (!inspection.hasClaude) {
    steps.push({ op: "write", path: join(targetDir, claudeFile) });
  }

  if (!existsSync(join(targetDir, ".gitattributes"))) {
    steps.push({
      op: "write",
      path: join(targetDir, ".gitattributes"),
      detail: "markdown diff/eol attributes",
    });
  }

  steps.push({
    op: inspection.hasGitignore ? "append" : "write",
    path: join(targetDir, ".gitignore"),
    detail: privateAgent ? "private _agent/ defaults" : "content-repo defaults",
  });

  steps.push({ op: "commit", detail: "Initial ideaspace scaffold (scaffold paths only)" });

  return { steps };
}

function renderPlanText(opts: {
  targetDir: string;
  name?: string;
  shape: Shape;
  privateAgent: boolean;
  plan: Plan;
  nestedInRepo: string | null;
  /** Present when scaffolding an agent — the plan must say so before --yes. */
  agentName?: string;
  homeMode?: boolean;
  existingHomeMap?: boolean;
  /** Present under --foundation — the plan must say the shape is the old one. */
  foundationNote?: string;
}): string {
  const { targetDir, name, shape, privateAgent, plan, nestedInRepo, agentName, homeMode, existingHomeMap, foundationNote } = opts;
  const lines: string[] = [];
  lines.push(
    `Plan for ${describeTarget(targetDir, name)} — ${homeMode ? existingHomeMap ? "home (existing home.map.md preserved)" : "home (with empty home.map.md)" : agentName ? `agent: ${agentName} (the repo IS its character)` : `shape: ${shape}`}${privateAgent ? " (private _agent/)" : ""}`,
  );
  if (nestedInRepo) {
    lines.push("");
    lines.push(nestingNotice(targetDir, nestedInRepo));
  }
  if (foundationNote) {
    lines.push("");
    lines.push(foundationNote);
  }
  lines.push("");
  for (const step of plan.steps) {
    const tag = step.op.toUpperCase().padEnd(9);
    const detail = step.detail ? ` — ${step.detail}` : "";
    const path = step.path ? ` ${step.path}` : "";
    lines.push(`  ${tag}${path}${detail}`);
  }
  lines.push("");
  lines.push("Re-run with --yes to apply.");
  return lines.join("\n");
}

async function applyPlan(opts: {
  targetDir: string;
  inspection: Inspection;
  privateAgent: boolean;
  contract: Record<string, string>;
  contractShape: ContractShape;
  claudeMd: string;
  homeMapMd?: string;
  homeSkillMd?: string;
}): Promise<{
  versioned: boolean;
  gitNote?: string;
  /** The first save stopped because nothing says who signs it; `gitNote` is then the person's sentence. */
  unsigned?: boolean;
  commitPaths: string[];
  rootNodeId: string | null;
}> {
  const { targetDir, inspection, privateAgent, contract, contractShape, claudeMd, homeMapMd, homeSkillMd } = opts;
  let rootNodeId: string | null = null;
  let materializedContract = contract;
  if (!privateAgent) {
    // The root entrypoint carries identity: agreement.md, or foundation.md
    // under --foundation.
    const declared = mintDeclaredRootIdentity(contract[contractShape]);
    rootNodeId = declared.rootNodeId;
    materializedContract = { ...contract, [contractShape]: declared.content };
  }

  // Relative paths this scaffold wrote that belong in the initial commit.
  // In the private-_agent/ shape, `_agent/` and CLAUDE.local.md are gitignored
  // by design — they are written but never staged.
  const commitPaths: string[] = [];
  const trackAgent = !privateAgent;

  // 1. Materialize files. The local space always succeeds — git or not.
  await fs.mkdir(targetDir, { recursive: true });
  await fs.mkdir(join(targetDir, "_agent"), { recursive: true });
  for (const [name, content] of Object.entries(materializedContract)) {
    const rel = join("_agent", `${name}.md`);
    await fs.writeFile(join(targetDir, rel), content, "utf-8");
    if (trackAgent) commitPaths.push(rel);
  }

  if (homeMapMd) {
    const mapRel = "home.map.md";
    const mapAbs = join(targetDir, mapRel);
    if (!existsSync(mapAbs)) {
      await fs.writeFile(mapAbs, homeMapMd, "utf-8");
      commitPaths.push(mapRel);
    }
  }

  if (homeSkillMd && !existsSync(join(targetDir, HOME_SKILL_PATH))) {
    await fs.mkdir(join(targetDir, "_agent", "skills"), { recursive: true });
    await fs.writeFile(join(targetDir, HOME_SKILL_PATH), homeSkillMd, "utf-8");
    commitPaths.push(HOME_SKILL_PATH);
  }

  if (contractShape === "foundation") {
    for (const [dim, content] of Object.entries(CONVENTION_READMES)) {
      const rel = join("_agent", dim, "README.md");
      const abs = join(targetDir, rel);
      if (!existsSync(abs)) {
        await fs.mkdir(join(targetDir, "_agent", dim), { recursive: true });
        await fs.writeFile(abs, content, "utf-8");
      }
      if (trackAgent) commitPaths.push(rel);
    }
  }

  const claudeFile = privateAgent ? "CLAUDE.local.md" : "CLAUDE.md";
  if (!inspection.hasClaude) {
    await fs.writeFile(join(targetDir, claudeFile), claudeMd, "utf-8");
    if (!privateAgent) commitPaths.push(claudeFile);
  }

  const gitattributesPath = join(targetDir, ".gitattributes");
  if (!existsSync(gitattributesPath)) {
    await fs.writeFile(gitattributesPath, GITATTRIBUTES, "utf-8");
    commitPaths.push(".gitattributes");
  }

  const gitignorePath = join(targetDir, ".gitignore");
  const existingIgnore = inspection.hasGitignore
    ? await fs.readFile(gitignorePath, "utf-8")
    : null;
  // null means the defaults are already there — leave the file untouched.
  const mergedIgnore = gitignoreWithDefaults(existingIgnore, { privateAgent });
  if (mergedIgnore !== null) {
    await fs.writeFile(gitignorePath, mergedIgnore, "utf-8");
    commitPaths.push(".gitignore");
  }

  // 2. Best-effort git finalize: init → identity → initial commit. Any failure
  // (no git binary, no configured identity, …) leaves the materialized space
  // intact and reports how to add history later — never a partial abort.
  // The commit is pathspec-scoped to what this scaffold wrote: `git add .`
  // followed by a bare commit would sweep anything the user already had
  // staged (or untracked) in an existing repo into the scaffold commit.
  const availability = gitAvailability();
  if (availability.state !== "usable") {
    return { versioned: false, gitNote: availability.hint, commitPaths, rootNodeId };
  }
  let signing = false;
  try {
    if (!inspection.isGitRepo) {
      runGit(targetDir, ["init", "-q", "-b", "main"]);
    }
    // Set complete repo-local identity before the initial commit so later
    // protocol-effect commits need no credential or network lookup.
    await maybeSetIdentity(targetDir);
    // Never fall through to a bare `git commit` — an empty pathspec list would
    // commit the whole index. Empty only occurs in an existing repo where the
    // scaffold had nothing committable to add (e.g. private _agent/ shape with
    // boundary files already in place).
    if (commitPaths.length) {
      runGit(targetDir, ["add", "--", ...commitPaths]);
      signing = true;
      runGit(targetDir, [...NEVER_GUESS, "commit", "-q", "-m", "Initial ideaspace scaffold", "--", ...commitPaths]);
    }
    return { versioned: true, commitPaths, rootNodeId };
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err);
    // Git never guesses a name: with none set the repo is made and its first save stops, in the person's words.
    const unsigned = signing && signingIdentityMissing(targetDir);
    return {
      versioned: false,
      gitNote: unsigned ? notSigned("the new repo wasn't saved to history") : said,
      ...(unsigned ? { unsigned } : {}),
      commitPaths,
      rootNodeId,
    };
  }
}

/** Set complete repo-local IdeaSpaces identity; silent no-op if account resolution fails. */
async function maybeSetIdentity(targetDir: string): Promise<void> {
  const stored = loadStoredCredentials();
  if (!stored) return;
  try {
    // Best-effort identity wiring: the identity read itself has a short timeout and
    // no cold-start retry. A saved session may first renew under its own bounded deadline.
    const me = await fetchAuthMe(
      { apiUrl: stored.api_url, apiKey: stored.api_key, sessionId: stored.session?.id },
      { timeoutMs: 2000, retry: false },
    );
    if (!me.username) return;
    runGit(targetDir, ["config", "--local", "user.email", identityEmail(me.username)]);
    runGit(targetDir, [
      "config",
      "--local",
      "user.name",
      identityName({ name: me.name, username: me.username }),
    ]);
  } catch {
    // Don't block create on transient auth/network failure.
  }
}

function runGit(cwd: string, args: string[]): void {
  const r = spawnSync(gitBinary(), ["-C", cwd, ...args], {
    env: withCallSettings({ ...process.env, GIT_CONFIG_PARAMETERS: undefined }),
    encoding: "utf-8",
  });
  if (r.error) {
    // Spawn failure (e.g. git not on PATH) — status is null, streams undefined.
    throw new Error(`git ${args.join(" ")}: ${r.error.message}`);
  }
  if (r.status !== 0) {
    const message = (r.stderr ?? "").trim() || (r.stdout ?? "").trim() || `exit ${r.status}`;
    throw new Error(`git ${args.join(" ")}: ${message}`);
  }
}

/**
 * Real path of `target`, resolving symlinks on the portion that already exists
 * and re-appending the not-yet-created tail. Needed because git reports
 * realpaths while `resolve()`-d user input keeps symlinks (e.g. macOS `/tmp` →
 * `/private/tmp`) — comparing or relativizing the two raw forms is wrong.
 */
function effectiveRealPath(target: string): string {
  let probe = target;
  const suffix: string[] = [];
  while (!existsSync(probe)) {
    const parent = resolve(probe, "..");
    if (parent === probe) return target; // nothing on the path exists
    suffix.unshift(basename(probe));
    probe = parent;
  }
  const real = realpathSync.native(probe);
  return suffix.length ? join(real, ...suffix) : real;
}

/**
 * Root of a git repo that *encloses* `targetDir` without being it — the parent
 * repo a new nested ideaspace would land inside. Returns null when the target
 * isn't under any repo, or is itself a repo root (then there's no nesting).
 * Probes from the nearest existing ancestor so it works before the dir exists.
 */
function enclosingRepoRoot(targetDir: string): string | null {
  let probe = targetDir;
  while (!existsSync(probe)) {
    const parent = resolve(probe, "..");
    if (parent === probe) return null;
    probe = parent;
  }
  const r = spawnSync(gitBinary(), ["-C", probe, "rev-parse", "--show-toplevel"], { encoding: "utf-8" });
  if (r.status !== 0) return null;
  const reportedRoot = r.stdout.trim();
  if (!reportedRoot) return null;
  const root = realpathSync.native(reportedRoot);
  // Compare against the target's real path so "is the target itself the repo
  // root?" holds even when git's toplevel is a realpath (notably on macOS).
  return root !== effectiveRealPath(targetDir) ? root : null;
}

/**
 * `create --why` only. Home's own Git leaves a Space made inside it out: Home's words say a child is "never tracked by Home's own Git". Only a Home (its
 * root holds `home.map.md`, Home's mark while it lasts) is changed; any other repo keeps the notice. The line is committed by itself,
 * and only when the .gitignore had no other change. `null`: not a Home, left as the notice says.
 */
function leaveOutOfHome(parentRoot: string, targetDir: string): "committed" | "already" | "written-dirty" | "written-uncommitted" | null {
  if (!existsSync(join(parentRoot, "home.map.md"))) return null;
  const rel = (relative(parentRoot, effectiveRealPath(targetDir)) || basename(targetDir)).split(sep).join("/");
  const line = `/${rel}/`;
  const file = join(parentRoot, ".gitignore");
  const before = existsSync(file) ? readFileSync(file, "utf-8") : "";
  if (before.split(/\r?\n/).some((existing) => existing.trim() === line || existing.trim() === `${rel}/` || existing.trim() === `/${rel}`)) return "already";
  const status = spawnSync(gitBinary(), ["-C", parentRoot, "status", "--porcelain", "--", ".gitignore"], { encoding: "utf-8", env: withCallSettings(process.env) });
  const dirty = status.status !== 0 || status.stdout.trim() !== "";
  writeFileSync(file, `${before}${before && !before.endsWith("\n") ? "\n" : ""}# A Space this Home holds: its own repo, never tracked here.\n${line}\n`);
  if (dirty) return "written-dirty";
  const commit = spawnSync(gitBinary(), ["-C", parentRoot, ...NEVER_GUESS, "commit", "-q", "-m", `Leave ${rel} out of Home's Git: it is its own repo`, "--", ".gitignore"], { encoding: "utf-8", env: withCallSettings(process.env) });
  return commit.status === 0 ? "committed" : "written-uncommitted";
}

/** Heads-up that a new repo is being nested inside an existing one. */
function nestingNotice(targetDir: string, parentRoot: string): string {
  // Relativize against the target's real path: parentRoot is git's realpath, so
  // a raw symlinked targetDir would yield a bogus `../../` traversal hint.
  const rel = (relative(parentRoot, effectiveRealPath(targetDir)) || basename(targetDir))
    .split(sep)
    .join("/");
  return (
    `Note: this folder is inside git repo ${parentRoot}.\n` +
    `  Creating an independent ideaspace repo here — ${parentRoot} will see \`${rel}/\` as an untracked nested repo.\n` +
    `  Add \`${rel}/\` to ${join(parentRoot, ".gitignore")} to keep them separate.`
  );
}

function describeTarget(targetDir: string, name?: string): string {
  return name ? `./${basename(targetDir)}` : "the current directory";
}
