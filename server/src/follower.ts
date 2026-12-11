import type { BridgeResponse, ConnectedFile, RPCRequest, RPCResponse } from "./types.js";
import { BRIDGE_PROTOCOL, HANDOVER_MIN_PROTOCOL } from "./version.js";

const STALE_LEADER_WARNING =
  "An older figma-bridge server owns port 1994 and relays this request. It silently drops parameters it does not know (returnScreenshot, screenshot, includeLinks, ...), so those options have no effect. Quit every other app or window that runs figma-bridge (Cursor, Claude Desktop, extra Claude sessions), then restart Claude and the Figma plugin.";

/**
 * Follower proxies MCP tool calls to the leader via HTTP /rpc.
 */
export class Follower {
  private leaderProtocol: number | null = null;

  constructor(
    private leaderUrl: string,
    private protocol: number = BRIDGE_PROTOCOL
  ) {}

  /**
   * If the leader on the port is older than this process (but new enough to understand
   * handover), ask it to step down. Returns true when it agreed; the caller's election
   * loop then takes the port over once it is free. Older leaders cannot be asked.
   */
  async requestHandoverIfStale(): Promise<boolean> {
    try {
      const ping = await fetch(`${this.leaderUrl}/ping`, { signal: AbortSignal.timeout(2_000) });
      if (!ping.ok) return false;
      const body = (await ping.json().catch(() => null)) as { protocol?: unknown } | null;
      const leaderProtocol = typeof body?.protocol === "number" ? body.protocol : 0;
      if (leaderProtocol < HANDOVER_MIN_PROTOCOL || leaderProtocol >= this.protocol) return false;
      const response = await fetch(`${this.leaderUrl}/handover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: this.protocol }),
        signal: AbortSignal.timeout(2_000),
      });
      this.leaderProtocol = null; // re-read from whoever owns the port next
      if (response.ok) console.error(`Asked leader (protocol ${leaderProtocol}) to hand over the port`);
      return response.ok;
    } catch {
      return false;
    }
  }

  /** Protocol the leader reports on /ping (0 for servers that predate it); cached once known. */
  private async getLeaderProtocol(): Promise<number | null> {
    if (this.leaderProtocol !== null) return this.leaderProtocol;
    try {
      const response = await fetch(`${this.leaderUrl}/ping`, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) return null;
      const body = (await response.json().catch(() => null)) as { protocol?: unknown } | null;
      this.leaderProtocol = typeof body?.protocol === "number" ? body.protocol : 0;
      if (this.leaderProtocol < BRIDGE_PROTOCOL) {
        console.error(`Warning: ${STALE_LEADER_WARNING}`);
      }
      return this.leaderProtocol;
    } catch {
      return null;
    }
  }

  send(requestType: string, nodeIds?: string[], fileKey?: string): Promise<BridgeResponse> {
    return this.sendWithParams(requestType, nodeIds, undefined, fileKey);
  }

  async sendWithParams(
    requestType: string,
    nodeIds?: string[],
    params?: Record<string, unknown>,
    fileKey?: string
  ): Promise<BridgeResponse> {
    const rpcReq: RPCRequest = { tool: requestType };
    if (nodeIds && nodeIds.length > 0) rpcReq.nodeIds = nodeIds;
    if (params && Object.keys(params).length > 0) rpcReq.params = params;
    if (fileKey) rpcReq.fileKey = fileKey;

    const response = await fetch(`${this.leaderUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rpcReq),
      signal: AbortSignal.timeout(210_000),
    });

    if (!response.ok) {
      // The leader answers validation failures with a 400 whose body names the
      // offending field — surface it instead of a bare status code (#35).
      const body = (await response.json().catch(() => null)) as RPCResponse | null;
      throw new Error(body?.error ?? `Leader returned status ${response.status}`);
    }

    const rpcResp = (await response.json()) as RPCResponse;

    if (rpcResp.error) {
      throw new Error(rpcResp.error);
    }

    const leaderProtocol = await this.getLeaderProtocol();
    const leaderIsStale = leaderProtocol !== null && leaderProtocol < BRIDGE_PROTOCOL;

    return {
      type: requestType,
      requestId: "",
      data: rpcResp.data,
      ...(leaderIsStale ? { warning: STALE_LEADER_WARNING } : {}),
    };
  }

  async listConnectedFiles(): Promise<ConnectedFile[]> {
    const response = await fetch(`${this.leaderUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "list_files" } as RPCRequest),
      signal: AbortSignal.timeout(5_000),
    });

    if (!response.ok) {
      throw new Error(`Leader returned status ${response.status}`);
    }

    const rpcResp = (await response.json()) as RPCResponse;
    if (rpcResp.error) {
      throw new Error(rpcResp.error);
    }

    return (rpcResp.data as ConnectedFile[]) ?? [];
  }

  async ping(): Promise<boolean> {
    try {
      const response = await fetch(`${this.leaderUrl}/ping`, {
        signal: AbortSignal.timeout(2_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
