// Each agent owns one git ref that holds its shared state as a commit message.
// refs/huddle/out/<id>   written by this clone's agents
// refs/huddle/in/<id>    fetched from the remote, where they are refs/huddle/<id>
// Only its owner writes a ref, so there is nothing to merge.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_FILES, parseAgent } from "./model.js";
import { git, tryGit } from "./repo.js";
export const OUT = "refs/huddle/out/";
export const IN = "refs/huddle/in/";
const DAY = 24 * 60 * 60 * 1000;
const KEEP_MESSAGES = 7 * DAY;
const KEEP_QUESTIONS = 30 * DAY;
const HEARTBEAT = 2 * 60 * 1000;
export function pause(milliseconds) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}
/** Runs one process at a time. Returns null when another process holds the lock for longer than `wait`. */
export function withLock(repo, name, wait, stale, action) {
    mkdirSync(repo.home, { recursive: true });
    const lock = join(repo.home, `${name}.lock`);
    const deadline = Date.now() + wait;
    for (;;) {
        try {
            mkdirSync(lock);
            break;
        }
        catch (error) {
            // Windows says EPERM for a moment while another process removes the lock.
            if (!(error instanceof Error && "code" in error && (error.code === "EEXIST" || error.code === "EPERM")))
                throw error;
            try {
                if (Date.now() - statSync(lock).mtimeMs > stale)
                    rmSync(lock, { recursive: true, force: true });
            }
            catch {
                // The other process released it just now.
            }
            if (Date.now() >= deadline)
                return null;
            pause(20);
        }
    }
    try {
        return action();
    }
    finally {
        rmSync(lock, { recursive: true, force: true });
    }
}
export function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    }
    catch {
        return null;
    }
}
export function writeFile(file, content) {
    const temporary = `${file}.${process.pid}`;
    writeFileSync(temporary, content);
    renameSync(temporary, file);
}
export function agents(repo) {
    const found = new Map();
    const output = git(repo.root, ["for-each-ref", "--format=%(refname)%00%(contents)%00", OUT, IN]);
    const parts = output.split("\0");
    for (let index = 0; index + 1 < parts.length; index += 2) {
        const ref = (parts[index] ?? "").trim();
        const id = ref.slice(ref.lastIndexOf("/") + 1);
        const agent = parseAgent(id, parts[index + 1] ?? "");
        const known = found.get(id);
        if (agent && (!known || agent.revision > known.revision))
            found.set(id, agent);
    }
    return found;
}
function save(repo, agent) {
    const tree = git(repo.root, ["mktree"]).trim();
    const { id, ...shared } = agent;
    const commit = git(repo.root, ["-c", "commit.gpgsign=false", "commit-tree", tree], { input: JSON.stringify(shared) }).trim();
    git(repo.root, ["update-ref", OUT + id, commit]);
}
export function developerName(repo) {
    const chosen = tryGit(repo.root, ["config", "huddle.name"]);
    if (chosen)
        return chosen;
    const full = tryGit(repo.root, ["config", "user.name"]) ?? "someone";
    return full.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "someone";
}
export function branchName(repo) {
    return tryGit(repo.root, ["branch", "--show-current"]) || `detached-${repo.id.slice(0, 4)}`;
}
/** The files this branch changes compared with the main branch, saved or not. */
export function changedFiles(repo) {
    const main = tryGit(repo.root, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
    const candidates = [main, "origin/main", "origin/master"].filter((name) => !!name && name !== "origin/HEAD");
    const base = candidates.map((name) => tryGit(repo.root, ["merge-base", "HEAD", name])).find(Boolean) ?? "HEAD";
    const changed = tryGit(repo.root, ["-c", "core.quotepath=false", "diff", "--name-only", base]) ?? "";
    const added = tryGit(repo.root, ["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"]) ?? "";
    return [...new Set(`${changed}\n${added}`.split("\n").map((file) => file.trim()).filter(Boolean))].sort().slice(0, MAX_FILES);
}
function emptyAgent(repo) {
    return {
        id: repo.id, developer: developerName(repo), branch: branchName(repo), task: "", files: [], claims: [], messages: [],
        handoff: null, left: false, seen: 0, revision: 0,
    };
}
/** Changes this worktree's shared state. `change` returns false when there is nothing to save. */
export function update(repo, change) {
    const result = withLock(repo, "state", 5000, 10000, () => {
        const me = agents(repo).get(repo.id) ?? emptyAgent(repo);
        if (change(me) === false)
            return me;
        const now = Date.now();
        me.messages = me.messages.filter((message) => now - message.at < (message.kind === "question" ? KEEP_QUESTIONS : KEEP_MESSAGES));
        me.seen = now;
        me.revision += 1;
        save(repo, me);
        return me;
    });
    if (!result)
        throw new Error("another huddle command is still running");
    return result;
}
/** Records where this agent is working, and that it is still there. */
export function checkIn(repo) {
    const files = changedFiles(repo);
    const branch = branchName(repo);
    const developer = developerName(repo);
    return update(repo, (me) => {
        const same = !me.left && me.branch === branch && me.developer === developer && me.files.join("\n") === files.join("\n");
        if (same && Date.now() - me.seen < HEARTBEAT)
            return false;
        // A handoff describes the branch it was written on.
        if (me.branch !== branch)
            me.handoff = null;
        Object.assign(me, { files, branch, developer, left: false });
        return true;
    });
}
