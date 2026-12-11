import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

export const VERSION = pkg.version;

/**
 * Bumped whenever the RPC parameters change in a way an older leader would silently
 * drop (its schemas strip unknown fields). Leaders report it on /ping; followers warn
 * when the leader on the port is older than they are.
 * 2: returnScreenshot / screenshot / includeLinks, component, variable and style tools.
 * 3: leaders accept POST /handover from a follower with a newer protocol and step down,
 *    so a fresh install can replace a stale leader without quitting every client by hand.
 */
export const BRIDGE_PROTOCOL = 3;

/** First protocol whose leaders understand POST /handover. */
export const HANDOVER_MIN_PROTOCOL = 3;
