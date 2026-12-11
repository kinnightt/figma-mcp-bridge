import { Leader } from "./leader.js";
import { Follower } from "./follower.js";
import { Role } from "./types.js";
import type { BridgeResponse, ConnectedFile } from "./types.js";
import { BRIDGE_PROTOCOL } from "./version.js";

/** After stepping down for a newer process, do not reclaim the port for this long. */
const HANDOVER_COOLDOWN_MS = 20_000;

/**
 * Node is the dynamic handler that switches between leader and follower roles.
 * It routes MCP tool calls to the appropriate backend based on its current role.
 */
export class Node {
  private _role: Role = Role.Unknown;
  private leader: Leader | null = null;
  private follower: Follower;
  private handedOverAt = 0;

  constructor(
    private port: number,
    private host: string,
    private protocol: number = BRIDGE_PROTOCOL
  ) {
    this.follower = new Follower(`http://localhost:${port}`, protocol);
  }

  /** True while this process has just yielded the port to a newer one. */
  get inHandoverCooldown(): boolean {
    return Date.now() - this.handedOverAt < HANDOVER_COOLDOWN_MS;
  }

  requestHandoverIfStale(): Promise<boolean> {
    return this.follower.requestHandoverIfStale();
  }

  get role(): Role {
    return this._role;
  }

  get roleName(): string {
    switch (this._role) {
      case Role.Leader:
        return "LEADER";
      case Role.Follower:
        return "FOLLOWER";
      default:
        return "UNKNOWN";
    }
  }

  send(requestType: string, nodeIds?: string[], fileKey?: string): Promise<BridgeResponse> {
    return this.sendWithParams(requestType, nodeIds, undefined, fileKey);
  }

  sendWithParams(
    requestType: string,
    nodeIds?: string[],
    params?: Record<string, unknown>,
    fileKey?: string
  ): Promise<BridgeResponse> {
    if (this._role === Role.Leader && this.leader) {
      return this.leader.getBridge().sendWithParams(requestType, nodeIds, params, fileKey);
    }
    return this.follower.sendWithParams(requestType, nodeIds, params, fileKey);
  }

  listConnectedFiles(): ConnectedFile[] | undefined {
    if (this._role === Role.Leader && this.leader) {
      return this.leader.getBridge().listConnectedFiles();
    }
    // Followers return undefined — the tool handler falls back to RPC
    return undefined;
  }

  async becomeLeader(): Promise<void> {
    if (this._role === Role.Leader) return;

    const leader = new Leader(this.port, this.host, this.protocol, () => {
      console.error("A newer figma-bridge asked for the port, stepping down");
      this.handedOverAt = Date.now();
      this.becomeFollower();
    });
    await leader.start();

    this.leader = leader;
    this._role = Role.Leader;
    console.error("Became LEADER");
  }

  becomeFollower(): void {
    if (this._role === Role.Follower) return;

    if (this.leader) {
      this.leader.stop();
      this.leader = null;
    }

    this._role = Role.Follower;
    console.error("Became FOLLOWER");
  }

  stop(): void {
    if (this.leader) {
      this.leader.stop();
      this.leader = null;
    }
    this._role = Role.Unknown;
  }
}
