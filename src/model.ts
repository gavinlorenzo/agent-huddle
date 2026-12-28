// What each agent shares. Other people's machines write these, so everything read is checked.

export type Address =
  | { kind: "all" }
  | { kind: "developer"; developer: string }
  | { kind: "agent"; id: string; name: string };

export type Message =
  | { kind: "note"; id: string; at: number; to: Address; text: string }
  | { kind: "question"; id: string; at: number; to: Address; text: string }
  | { kind: "answer"; id: string; at: number; to: Address; text: string; question: string };

export type Claim = { what: string; at: number };

export type Agent = {
  id: string;
  developer: string;
  branch: string;
  task: string;
  files: string[];
  claims: Claim[];
  messages: Message[];
  handoff: { text: string; at: number } | null;
  left: boolean;
  seen: number;
  /** Goes up with every change, so the newest copy wins. */
  revision: number;
};

export const MAX_TEXT = 8000;
export const MAX_FILES = 300;

export const nameOf = (agent: Agent): string => `${agent.developer}/${agent.branch}`;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** Plain text only: no terminal control codes, and no unlimited length. */
export function clean(text: string, limit = MAX_TEXT): string {
  const plain = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return plain.length > limit ? plain.slice(0, limit) + "…" : plain;
}
const text = (value: unknown, limit = MAX_TEXT): string => (typeof value === "string" ? clean(value, limit) : "");
const line = (value: unknown, limit = 200): string => text(value, limit).replace(/\s*\n\s*/g, " ");
const time = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value: unknown, limit: number): unknown[] => (Array.isArray(value) ? value.slice(-limit) : []);

function parseAddress(value: unknown): Address | null {
  if (!isFields(value)) return null;
  switch (value.kind) {
    case "all":
      return { kind: "all" };
    case "developer":
      return { kind: "developer", developer: line(value.developer) };
    case "agent":
      return { kind: "agent", id: line(value.id), name: line(value.name) };
    default:
      return null;
  }
}

function parseMessage(value: unknown): Message | null {
  if (!isFields(value)) return null;
  const to = parseAddress(value.to);
  const common = { id: line(value.id, 40), at: time(value.at), text: text(value.text) };
  if (!to || !common.id || !common.text) return null;
  switch (value.kind) {
    case "note":
    case "question":
      return { kind: value.kind, ...common, to };
    case "answer":
      return { kind: "answer", ...common, to, question: line(value.question, 40) };
    default:
      return null;
  }
}

export function parseAgent(id: string, json: string): Agent | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isFields(value) || !line(value.developer)) return null;
  return {
    id,
    developer: line(value.developer, 60),
    branch: line(value.branch),
    task: line(value.task, 300),
    files: list(value.files, MAX_FILES).map((file) => line(file, 400)).filter(Boolean),
    claims: list(value.claims, 50).flatMap((claim) => (isFields(claim) && line(claim.what) ? [{ what: line(claim.what), at: time(claim.at) }] : [])),
    messages: list(value.messages, 200).flatMap((message) => parseMessage(message) ?? []),
    handoff: isFields(value.handoff) && text(value.handoff.text) ? { text: text(value.handoff.text), at: time(value.handoff.at) } : null,
    left: value.left === true,
    seen: time(value.seen),
    revision: time(value.revision),
  };
}

export function isFor(message: Message, agent: Agent): boolean {
  switch (message.to.kind) {
    case "all":
      return true;
    case "developer":
      return message.to.developer.toLowerCase() === agent.developer.toLowerCase();
    case "agent":
      return message.to.id === agent.id;
  }
}
