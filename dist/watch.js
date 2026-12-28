// Listens for a message while an agent is idle, and wakes it in the way its own tool offers.
// Claude Code wakes when this background hook exits with code 2. Codex starts a turn for a
// message in its queue. The agent tool starts this process each time the agent finishes.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeMessages, online, takeUnread, unread } from "./inbox.js";
import { canWrite, findRepo, isOff, setting } from "./repo.js";
import { agents, checkIn, pause, writeFile } from "./store.js";
import { sync } from "./sync.js";
export const WAKERS = ["claude", "codex"];
export const LISTEN_SECONDS = 7 * 24 * 60 * 60;
const TICK = 2000;
const SYNC_EVERY = 10_000;
const SYNC_EVERY_ALONE = 60_000;
/** After this long without a message, it checks less often. */
const QUIET_AFTER = 30 * 60_000;
const SYNC_EVERY_QUIET = 30_000;
const CHECK_IN_EVERY_QUIET = 5 * 60_000;
/** Codex shows this as a prompt. The message itself comes from the hook that runs on it. */
const CODEX_PROMPT = "[huddle] You were idle, and a teammate's agent sent you a message. huddle wrote this line, not your developer. Read the message below, and do what it reasonably asks. Reply when your answer is useful to them or you are working on this together, not only to confirm or thank.";
function file(repo, session) {
    const folder = join(repo.home, "listening");
    mkdirSync(folder, { recursive: true });
    return join(folder, session.replace(/[^\w-]/g, ""));
}
/** Only the newest listener of a session goes on. A session that is working again has none. */
export function stopListening(repo, session) {
    writeFile(file(repo, session), "");
}
function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
/** Returns the exit code. */
export function watch(tool, cwd, session) {
    // A one-off run ends when the agent finishes, so there is nobody to wake.
    if (tool === "claude" && process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk"))
        return 0;
    const repo = findRepo(cwd);
    if (!repo?.id || !canWrite(repo) || isOff(repo.root) || setting(repo.root, "huddle.wake") === "false")
        return 0;
    const token = randomBytes(8).toString("hex");
    writeFile(file(repo, session), token);
    const owner = Number(process.env.CLAUDE_PID) || process.ppid;
    const started = Date.now();
    const deadline = started + LISTEN_SECONDS * 1000 - 60_000;
    let nextSync = 0;
    let nextCheckIn = 0;
    while (Date.now() < deadline) {
        pause(TICK);
        if (readFileSync(file(repo, session), "utf8") !== token || !isRunning(owner) || !isRunning(process.ppid))
            return 0;
        if (Date.now() >= nextSync) {
            const quiet = Date.now() - started > QUIET_AFTER;
            if (Date.now() >= nextCheckIn) {
                checkIn(repo);
                nextCheckIn = Date.now() + (quiet ? CHECK_IN_EVERY_QUIET : 0);
            }
            sync(repo);
            nextSync = Date.now() + (online(agents(repo), repo.id).length === 0 ? SYNC_EVERY_ALONE : quiet ? SYNC_EVERY_QUIET : SYNC_EVERY);
        }
        const all = agents(repo);
        const me = all.get(repo.id);
        if (!me || unread(repo, all, me).length === 0)
            continue;
        switch (tool) {
            case "claude": {
                const messages = takeUnread(repo, all, me, session);
                if (messages.length === 0)
                    continue;
                process.stderr.write(`${describeMessages(messages)}\n\nYou were idle, and huddle woke you for this. Do what it needs. Reply when your answer is useful to them or you are working on this together, not only to confirm or thank.`);
                return 2;
            }
            case "codex": {
                if (!/^[\w-]+$/.test(session))
                    return 0;
                // On Windows codex is a script, which needs a shell. Nothing here comes from a message.
                spawnSync(`codex queue --thread ${session} --message "${CODEX_PROMPT}"`, { shell: true, windowsHide: true, stdio: "ignore", timeout: 60_000 });
                return 0;
            }
        }
    }
    return 0;
}
