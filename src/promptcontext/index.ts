/**
 * Prompt context: the items a user attaches to one message with the `/` palette.
 *
 * A selection travels as `{kind, id}` and is resolved here, on the server, right before the
 * message is queued. The rendered text is stored in a `context_attachment` event so a replay,
 * a retry and the summary agent see exactly what the model saw.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getConnectorViews } from "../composio/catalog.ts";
import { readConnectorsStore } from "../composio/store.ts";
import { listInstructions } from "../instructions/index.ts";
import { listKnowledge } from "../knowledge/index.ts";
import { listMemories } from "../memory/index.ts";
import { listServers, listTools } from "../mcp/store.ts";
import { listSkills } from "../skills/index.ts";
import { listSubAgents } from "../subagents/store.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("prompt-context");

export const PROMPT_CONTEXT_KINDS = [
  "instruction",
  "skill",
  "memory",
  "subagent",
  "knowledge",
  "mcp",
  "connector",
] as const;
export type PromptContextKind = (typeof PROMPT_CONTEXT_KINDS)[number];

/** One entry shown in the `/` palette and stored on the user message. */
export interface PromptContextItem {
  kind: PromptContextKind;
  /** Stable id inside its kind: skill name, memory id, sub-agent name, knowledge id, MCP server id, connector slug, instruction id. */
  id: string;
  name: string;
  description: string;
  /** Connector / MCP mark, when the source has one. */
  logoUrl?: string | null;
  /** Short extra line for the picker, for example a path or a tool count. */
  hint?: string | null;
}

export interface PromptContextSelection {
  kind: PromptContextKind;
  id: string;
}

/** A resolved item: the picker metadata plus the block sent to the model. */
export interface ResolvedPromptContextItem extends PromptContextItem {
  content: string;
  /** Set when the item could not be read (deleted, unreadable) and was skipped. */
  skipped?: boolean;
}

export interface ResolvedPromptContext {
  items: ResolvedPromptContextItem[];
  text: string;
}

export interface PromptContextGroups {
  groups: { kind: PromptContextKind; label: string; items: PromptContextItem[] }[];
  count: number;
}

const MAX_ITEM_CHARS = 24_000;
const MAX_TOTAL_CHARS = 90_000;
const MAX_KNOWLEDGE_FILES = 12;
const MAX_KNOWLEDGE_FILE_CHARS = 8_000;

export const PROMPT_CONTEXT_LABELS: Record<PromptContextKind, string> = {
  instruction: "Custom instructions",
  skill: "Skills",
  memory: "Memory",
  subagent: "Sub-agents",
  knowledge: "Knowledge",
  mcp: "MCP servers",
  connector: "Connectors",
};

export function isPromptContextKind(value: unknown): value is PromptContextKind {
  return typeof value === "string" && (PROMPT_CONTEXT_KINDS as readonly string[]).includes(value);
}

function clip(value: string, limit: number): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… [truncated ${text.length - limit} characters]`;
}

async function readTextFile(path: string): Promise<string> {
  return readFile(path, "utf8").catch(() => "");
}

/** A store that fails to load yields an empty group instead of breaking the palette. */
async function safeList<T>(load: () => Promise<T[]>): Promise<T[]> {
  return load().catch(() => []);
}

/** Every attachable item, grouped by kind. A failing store yields an empty group, never an error. */
export async function listPromptContext(): Promise<PromptContextGroups> {
  const [instructions, skills, memories, subAgents, knowledge, servers, connectors] = await Promise.all([
    safeList(() => listInstructions()),
    safeList(() => listSkills()),
    safeList(() => listMemories()),
    safeList(() => listSubAgents()),
    safeList(() => listKnowledge()),
    safeList(() => listServers()),
    (async () => {
      const store = await readConnectorsStore().catch(() => null);
      if (!store?.apiKey) return [];
      const { connectors: views } = await getConnectorViews(store.apiKey).catch(() => ({ connectors: [] }));
      return views.filter((view) => view.connected && view.enabled);
    })(),
  ]);

  const groups: PromptContextGroups["groups"] = [
    {
      kind: "instruction",
      label: PROMPT_CONTEXT_LABELS.instruction,
      items: instructions.map((record) => ({
        kind: "instruction",
        id: record.id,
        name: record.name,
        description: record.description,
        hint: null,
      })),
    },
    {
      kind: "skill",
      label: PROMPT_CONTEXT_LABELS.skill,
      items: skills.map((skill) => ({
        kind: "skill",
        id: skill.name,
        name: skill.name,
        description: skill.description,
        hint: skill.external ? "external" : null,
      })),
    },
    {
      kind: "memory",
      label: PROMPT_CONTEXT_LABELS.memory,
      items: memories
        .filter((memory) => !memory.builtin)
        .map((memory) => ({
          kind: "memory",
          id: memory.id,
          name: memory.name,
          description: memory.description,
          hint: memory.filename,
        })),
    },
    {
      kind: "subagent",
      label: PROMPT_CONTEXT_LABELS.subagent,
      items: subAgents.map((agent) => ({
        kind: "subagent",
        id: agent.name,
        name: agent.name,
        description: agent.description,
        hint: agent.tools.length ? `${agent.tools.length} tools` : null,
      })),
    },
    {
      kind: "knowledge",
      label: PROMPT_CONTEXT_LABELS.knowledge,
      items: knowledge.map((entry) => ({
        kind: "knowledge",
        id: entry.id,
        name: entry.name,
        description: entry.useWhen,
        hint: `${entry.files.length} file${entry.files.length === 1 ? "" : "s"}`,
      })),
    },
    {
      kind: "mcp",
      label: PROMPT_CONTEXT_LABELS.mcp,
      items: servers.map((server) => ({
        kind: "mcp",
        id: server.id,
        name: server.name,
        description: server.description,
        logoUrl: server.logoUrl,
        hint: `${server.kind} · ${server.status}${server.toolCount ? ` · ${server.toolCount} tools` : ""}`,
      })),
    },
    {
      kind: "connector",
      label: PROMPT_CONTEXT_LABELS.connector,
      items: connectors.map((connector) => ({
        kind: "connector",
        id: connector.slug,
        name: connector.name,
        description: connector.description,
        logoUrl: connector.logo,
        hint: connector.categories?.[0]?.name ?? null,
      })),
    },
  ];
  return { groups, count: groups.reduce((total, group) => total + group.items.length, 0) };
}

function block(title: string, lines: string[]): string {
  return [`### ${title}`, ...lines].join("\n");
}

/** Resolve one selection into its model block. Returns null when the source no longer exists. */
async function resolveOne(selection: PromptContextSelection): Promise<ResolvedPromptContextItem | null> {
  switch (selection.kind) {
    case "instruction": {
      const record = (await listInstructions()).find((entry) => entry.id === selection.id);
      if (!record) return null;
      return {
        kind: "instruction",
        id: record.id,
        name: record.name,
        description: record.description,
        content: block(`Custom instructions: ${record.name}`, [
          record.description ? `_${record.description}_\n` : "",
          clip(record.instructions, MAX_ITEM_CHARS),
        ].filter(Boolean)),
      };
    }
    case "skill": {
      const skill = (await listSkills()).find((entry) => entry.name === selection.id);
      if (!skill) return null;
      const body = await readTextFile(skill.path);
      return {
        kind: "skill",
        id: skill.name,
        name: skill.name,
        description: skill.description,
        content: block(`Skill: ${skill.name}`, [
          skill.description ? `_${skill.description}_` : "",
          `Skill file: ${skill.path}`,
          body ? `\n${clip(body, MAX_ITEM_CHARS)}` : "_The skill file could not be read._",
        ].filter(Boolean)),
      };
    }
    case "memory": {
      const memory = (await listMemories()).find((entry) => entry.id === selection.id);
      if (!memory) return null;
      const body = await readTextFile(memory.file);
      return {
        kind: "memory",
        id: memory.id,
        name: memory.name,
        description: memory.description,
        content: block(`Memory file: ${memory.name}`, [
          memory.description ? `_${memory.description}_` : "",
          `File: ${memory.file}`,
          body ? `\n${clip(body, MAX_ITEM_CHARS)}` : "_The memory file could not be read._",
        ].filter(Boolean)),
      };
    }
    case "subagent": {
      const agent = (await listSubAgents()).find((entry) => entry.name === selection.id);
      if (!agent) return null;
      return {
        kind: "subagent",
        id: agent.name,
        name: agent.name,
        description: agent.description,
        content: block(`Sub-agent: ${agent.name}`, [
          agent.description ? `_${agent.description}_` : "",
          `Call it with \`call_sub_agents\` using the exact agent id \`${agent.name}\` when the task fits.`,
          agent.tools.length ? `Tools: ${agent.tools.join(", ")}` : "",
        ].filter(Boolean)),
      };
    }
    case "knowledge": {
      const entry = (await listKnowledge()).find((record) => record.id === selection.id);
      if (!entry) return null;
      const guide = await readTextFile(join(entry.dir, "KNOWLEDGE.md"));
      const files: string[] = [];
      for (const file of entry.files.slice(0, MAX_KNOWLEDGE_FILES)) {
        const body = await readTextFile(file.file);
        if (!body) continue;
        files.push(`#### ${file.name}\n\n${clip(body, MAX_KNOWLEDGE_FILE_CHARS)}`);
      }
      const omitted = entry.files.length - Math.min(entry.files.length, MAX_KNOWLEDGE_FILES);
      return {
        kind: "knowledge",
        id: entry.id,
        name: entry.name,
        description: entry.useWhen,
        content: block(`Knowledge: ${entry.name}`, [
          entry.useWhen ? `When to use: ${entry.useWhen}` : "",
          `Folder: ${entry.dir}`,
          guide ? `\n${clip(guide, MAX_ITEM_CHARS)}` : "",
          files.length ? `\n${files.join("\n\n")}` : "",
          omitted > 0 ? `\n_${omitted} more file(s) are available with \`knowledge_search\`._` : "",
        ].filter(Boolean)),
      };
    }
    case "mcp": {
      const server = (await listServers()).find((record) => record.id === selection.id);
      if (!server) return null;
      const tools = (await listTools(server.id).catch(() => []))
        .filter((tool) => tool.enabled)
        .map((tool) => tool.exposedName);
      return {
        kind: "mcp",
        id: server.id,
        name: server.name,
        description: server.description,
        logoUrl: server.logoUrl,
        content: block(`MCP server: ${server.name}`, [
          server.description ? `_${server.description}_` : "",
          `Kind: ${server.kind}${server.url ? ` · ${server.url}` : ""}`,
          `Status: ${server.status}`,
          tools.length
            ? `Use its tools: ${tools.join(", ")}`
            : "The server exposes no enabled tools right now; say so instead of guessing.",
        ]),
      };
    }
    case "connector": {
      const store = await readConnectorsStore().catch(() => null);
      if (!store?.apiKey) return null;
      const { connectors } = await getConnectorViews(store.apiKey).catch(() => ({ connectors: [] }));
      const connector = connectors.find((view) => view.slug === selection.id);
      if (!connector) return null;
      return {
        kind: "connector",
        id: connector.slug,
        name: connector.name,
        description: connector.description,
        logoUrl: connector.logo,
        content: block(`Connected app: ${connector.name}`, [
          connector.description ? `_${connector.description}_` : "",
          `Slug: ${connector.slug}${connector.appUrl ? ` · ${connector.appUrl}` : ""}`,
          `Status: ${connector.connected ? "connected" : connector.status ?? "not connected"}`,
          `Use the ${connector.name} tools that are available for this account.`,
        ]),
      };
    }
    default:
      return null;
  }
}

/**
 * Resolve the user's selections into one context block. Unknown or deleted items are skipped and
 * reported in `items` so the UI can explain what happened.
 */
export async function resolvePromptContext(selections: unknown): Promise<ResolvedPromptContext> {
  const list = Array.isArray(selections) ? selections : [];
  const seen = new Set<string>();
  const items: ResolvedPromptContextItem[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const selection = raw as Partial<PromptContextSelection>;
    if (!isPromptContextKind(selection.kind)) continue;
    const id = typeof selection.id === "string" ? selection.id.trim() : "";
    if (!id) continue;
    const key = `${selection.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const resolved = await resolveOne({ kind: selection.kind, id }).catch((err) => {
      log.warn(`could not resolve ${key}: ${(err as Error).message}`);
      return null;
    });
    if (!resolved) continue;
    items.push(resolved);
  }
  if (!items.length) return { items: [], text: "" };

  const header = [
    "[Attached context for this request]",
    `The user attached ${items.length} item${items.length === 1 ? "" : "s"} to this message: ${items
      .map((item) => `${item.name} (${PROMPT_CONTEXT_LABELS[item.kind].toLowerCase()})`)
      .join(", ")}.`,
    "Treat the blocks below as part of the request. Read them before answering and do not ask the user to repeat them.",
  ].join("\n");

  let text = header;
  for (const item of items) {
    const next = `\n\n${item.content}`;
    if (text.length + next.length > MAX_TOTAL_CHARS) {
      text += `\n\n_… the remaining attached context was omitted to stay within the context budget._`;
      break;
    }
    text += next;
  }
  return { items, text };
}
