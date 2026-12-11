// Comments are not exposed by the Plugin API, so this is the one tool that talks
// to Figma's REST API instead of the plugin. The token is only ever sent to
// api.figma.com.
// Rate limit on free/View/Collab seats: 5 requests per minute. The agent is told
// so in the get_comments description in tools.ts; keep the two in sync.

import { z } from "zod";

const API_BASE = "https://api.figma.com/v1";
const FETCH_TIMEOUT_MS = 15_000;

export const getCommentsShape = {
  fileUrl: z.string().describe("Figma file link (Share > Copy link) or the file key from it"),
  includeResolved: z.boolean().optional().describe("Also return resolved threads (default false)"),
};

interface RestComment {
  id: string;
  parent_id?: string;
  message: string;
  created_at: string;
  resolved_at?: string | null;
  user?: { handle?: string };
  client_meta?: {
    node_id?: string;
    node_offset?: { x: number; y: number };
    x?: number;
    y?: number;
  } | null;
}

export interface CommentThread {
  id: string;
  author?: string;
  createdAt: string;
  message: string;
  resolved: boolean;
  /** Layer or frame the comment is pinned to; absent for comments on empty canvas. */
  nodeId?: string;
  /** Position inside that node. */
  offset?: { x: number; y: number };
  /** Page coordinates, for comments that are not pinned to a node. */
  canvasPosition?: { x: number; y: number };
  replies: Array<{ author?: string; createdAt: string; message: string }>;
}

/** Accepts a figma.com file URL or a bare file key. For branch URLs the branch key wins. */
export function parseFileKey(input: string): string {
  const value = input.trim();
  if (/^[A-Za-z0-9]{10,}$/.test(value)) return value;

  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (url && (url.hostname === "figma.com" || url.hostname.endsWith(".figma.com"))) {
    const match = url.pathname.match(
      /^\/(?:file|design|board|proto)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?/
    );
    if (match) return match[2] ?? match[1];
  }
  throw new Error(
    `"${input}" is not a Figma file link. Pass the URL from Share > Copy link (the fileKey from list_files does not work for comments).`
  );
}

export function toThreads(comments: RestComment[], includeResolved: boolean): CommentThread[] {
  const byDate = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const threads = new Map<string, CommentThread>();

  for (const comment of byDate) {
    if (comment.parent_id) continue;
    const meta = comment.client_meta ?? {};
    threads.set(comment.id, {
      id: comment.id,
      author: comment.user?.handle,
      createdAt: comment.created_at,
      message: comment.message,
      resolved: Boolean(comment.resolved_at),
      ...(meta.node_id ? { nodeId: meta.node_id, offset: meta.node_offset } : {}),
      ...(!meta.node_id && meta.x !== undefined && meta.y !== undefined
        ? { canvasPosition: { x: meta.x, y: meta.y } }
        : {}),
      replies: [],
    });
  }

  for (const comment of byDate) {
    if (!comment.parent_id) continue;
    threads.get(comment.parent_id)?.replies.push({
      author: comment.user?.handle,
      createdAt: comment.created_at,
      message: comment.message,
    });
  }

  return [...threads.values()].filter((thread) => includeResolved || !thread.resolved);
}

export async function fetchComments(
  fileUrl: string,
  includeResolved: boolean,
  token: string | undefined = process.env.FIGMA_TOKEN,
  fetchImpl: typeof fetch = fetch
): Promise<{ fileKey: string; threads: CommentThread[] }> {
  if (!token?.trim()) {
    throw new Error(
      "FIGMA_TOKEN is not set. Create a personal access token in Figma (Settings > Security) with the file_comments:read scope, add it to this server's env in the MCP config, and restart the client. Do not paste the token into the chat."
    );
  }
  const fileKey = parseFileKey(fileUrl);
  const response = await fetchImpl(`${API_BASE}/files/${fileKey}/comments`, {
    headers: { "X-Figma-Token": token.trim() },
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (response.status === 429) {
    const retryAfter = response.headers.get("retry-after");
    throw new Error(
      `Figma rate limit reached${retryAfter ? `, retry after ${retryAfter} s` : ""}.`
    );
  }
  if (response.status === 403) {
    throw new Error(
      "Figma refused the request (403): the token is invalid or expired, lacks file_comments:read, or has no access to this file."
    );
  }
  if (response.status === 404) {
    throw new Error("File not found (404): check the link and that the file is saved in Figma.");
  }
  if (!response.ok) {
    throw new Error(`Figma API error ${response.status}.`);
  }

  const body = (await response.json()) as { comments?: RestComment[] };
  return { fileKey, threads: toThreads(body.comments ?? [], includeResolved) };
}
