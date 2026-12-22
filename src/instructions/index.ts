import { mkdir, stat } from "node:fs/promises";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { readJson, writeJson } from "../util/store.ts";

const log = createLogger("instructions");
const REGISTRY_VERSION = 1;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 300;
const MAX_INSTRUCTIONS = 20_000;

export interface InstructionRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: number;
  updatedAt: number;
}

interface InstructionRegistry {
  version: number;
  updatedAt: number;
  instructions: InstructionRecord[];
}

const lock = new Mutex();

function storeDir(): string {
  return datadir.instructions;
}

function registryFile(): string {
  return datadir.instructionsFile;
}

function validateName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (!name) throw new Error("Instruction name is required.");
  if (name.length > MAX_NAME) throw new Error(`Instruction name must be ${MAX_NAME} characters or fewer.`);
  return name;
}

function validateDescription(raw: unknown): string {
  const description = String(raw ?? "").trim();
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`Instruction description must be ${MAX_DESCRIPTION} characters or fewer.`);
  }
  return description;
}

function validateInstructions(raw: unknown): string {
  const instructions = String(raw ?? "").trim();
  if (!instructions) throw new Error("Instructions are required.");
  if (instructions.length > MAX_INSTRUCTIONS) {
    throw new Error(`Instructions must be ${MAX_INSTRUCTIONS.toLocaleString()} characters or fewer.`);
  }
  return instructions;
}

function normalizeRecord(value: unknown): InstructionRecord | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<InstructionRecord>;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : newId("ins");
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const instructions = typeof raw.instructions === "string" ? raw.instructions.trim() : "";
  if (!name || !instructions) return null;
  const now = Date.now();
  return {
    id,
    name: name.slice(0, MAX_NAME),
    description: typeof raw.description === "string" ? raw.description.trim().slice(0, MAX_DESCRIPTION) : "",
    instructions: instructions.slice(0, MAX_INSTRUCTIONS),
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : now,
  };
}

async function readRegistry(): Promise<InstructionRegistry> {
  const parsed = await readJson<InstructionRegistry>(registryFile());
  if (!parsed || !Array.isArray(parsed.instructions)) {
    return { version: REGISTRY_VERSION, updatedAt: Date.now(), instructions: [] };
  }
  const records: InstructionRecord[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of parsed.instructions) {
    const record = normalizeRecord(entry);
    if (!record) continue;
    const nameKey = record.name.toLowerCase();
    if (ids.has(record.id) || names.has(nameKey)) continue;
    ids.add(record.id);
    names.add(nameKey);
    records.push(record);
  }
  return {
    version: parsed.version ?? REGISTRY_VERSION,
    updatedAt: parsed.updatedAt ?? Date.now(),
    instructions: records,
  };
}

async function writeRegistry(registry: InstructionRegistry): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  registry.version = REGISTRY_VERSION;
  registry.updatedAt = Date.now();
  await writeJson(registryFile(), registry);
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  if (!(await stat(registryFile()).catch(() => null))) {
    await writeRegistry({ version: REGISTRY_VERSION, updatedAt: Date.now(), instructions: [] });
  }
}

function sorted(records: InstructionRecord[]): InstructionRecord[] {
  return records.toSorted((a, b) => a.name.localeCompare(b.name));
}

export function instructionsDir(): string {
  return storeDir();
}

export function instructionsRegistryFile(): string {
  return registryFile();
}

/** Create the instructions folder and registry on boot. */
export async function ensureInstructionStore(): Promise<InstructionRecord[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    return sorted(registry.instructions);
  });
}

export async function listInstructions(): Promise<InstructionRecord[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    return sorted(registry.instructions);
  });
}

export async function getInstruction(id: string): Promise<InstructionRecord> {
  const records = await listInstructions();
  const found = records.find((record) => record.id === id);
  if (!found) throw new Error(`Instruction “${id}” was not found.`);
  return found;
}

export async function createInstruction(input: {
  name: string;
  description?: string;
  instructions: string;
}): Promise<InstructionRecord> {
  return lock.run(async () => {
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const instructions = validateInstructions(input.instructions);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    if (registry.instructions.some((record) => record.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Custom instructions named “${name}” already exist.`);
    }
    const now = Date.now();
    const record: InstructionRecord = { id: newId("ins"), name, description, instructions, createdAt: now, updatedAt: now };
    registry.instructions.push(record);
    await writeRegistry(registry);
    log.info(`created custom instructions ${name}`);
    return record;
  });
}

export async function updateInstruction(
  id: string,
  patch: { name?: string; description?: string; instructions?: string },
): Promise<InstructionRecord> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const index = registry.instructions.findIndex((record) => record.id === id);
    if (index === -1) throw new Error("Custom instructions not found.");
    const existing = registry.instructions[index];
    const name = patch.name === undefined ? existing.name : validateName(patch.name);
    if (
      name.toLowerCase() !== existing.name.toLowerCase() &&
      registry.instructions.some((record) => record.id !== id && record.name.toLowerCase() === name.toLowerCase())
    ) {
      throw new Error(`Custom instructions named “${name}” already exist.`);
    }
    const record: InstructionRecord = {
      ...existing,
      name,
      description: patch.description === undefined ? existing.description : validateDescription(patch.description),
      instructions:
        patch.instructions === undefined ? existing.instructions : validateInstructions(patch.instructions),
      updatedAt: Date.now(),
    };
    registry.instructions[index] = record;
    await writeRegistry(registry);
    return record;
  });
}

export async function deleteInstruction(id: string): Promise<void> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const next = registry.instructions.filter((record) => record.id !== id);
    if (next.length === registry.instructions.length) throw new Error("Custom instructions not found.");
    registry.instructions = next;
    await writeRegistry(registry);
  });
}
