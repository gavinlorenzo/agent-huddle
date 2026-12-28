// What each agent shares. Other people's machines write these, so everything read is checked.
export const MAX_TEXT = 8000;
export const MAX_FILES = 300;
export const nameOf = (agent) => `${agent.developer}/${agent.branch}`;
const isFields = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** Plain text only: no terminal control codes, and no unlimited length. */
export function clean(text, limit = MAX_TEXT) {
    const plain = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
    return plain.length > limit ? plain.slice(0, limit) + "…" : plain;
}
const text = (value, limit = MAX_TEXT) => (typeof value === "string" ? clean(value, limit) : "");
const line = (value, limit = 200) => text(value, limit).replace(/\s*\n\s*/g, " ");
const time = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value, limit) => (Array.isArray(value) ? value.slice(-limit) : []);
function parseAddress(value) {
    if (!isFields(value))
        return null;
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
function parseMessage(value) {
    if (!isFields(value))
        return null;
    const to = parseAddress(value.to);
    const common = { id: line(value.id, 40), at: time(value.at), text: text(value.text) };
    if (!to || !common.id || !common.text)
        return null;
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
export function parseAgent(id, json) {
    let value;
    try {
        value = JSON.parse(json);
    }
    catch {
        return null;
    }
    if (!isFields(value) || !line(value.developer))
        return null;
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
export function isFor(message, agent) {
    switch (message.to.kind) {
        case "all":
            return true;
        case "developer":
            return message.to.developer.toLowerCase() === agent.developer.toLowerCase();
        case "agent":
            return message.to.id === agent.id;
    }
}
