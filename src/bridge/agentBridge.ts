import { BRIDGE_URL, isSpicetifyAvailable } from "./spotifyBridge";

export interface AgentCommand {
  id: string;
  action: string;
  args: Record<string, any>;
}

export type AgentCommandHandler = (
  action: string,
  args: Record<string, any>
) => Promise<Record<string, any>> | Record<string, any>;

/**
 * Connects the CrateLab UI (inside Spotify Desktop or browser) to the local
 * CrateLab Hub via Server-Sent Events so an MCP AI agent can inspect state
 * and control every sampler & Fusion FX feature in real time.
 */
export class AgentBridgeClient {
  private es: EventSource | null = null;
  private reconnectTimer: number | null = null;
  private onConnectionChange?: (connected: boolean) => void;
  private handler: AgentCommandHandler;
  private disposed = false;

  constructor(handler: AgentCommandHandler, onConnectionChange?: (connected: boolean) => void) {
    this.handler = handler;
    this.onConnectionChange = onConnectionChange;
  }

  start() {
    this.disposed = false;
    this.connect();
  }

  stop() {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.onConnectionChange?.(false);
  }

  async pushState(snapshot: Record<string, any>) {
    try {
      const surface = isSpicetifyAvailable() ? "spotify" : "web";
      await fetch(`${BRIDGE_URL}/agent/state?surface=${surface}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshot),
      });
    } catch {
      // Bridge offline; silent
    }
  }

  private connect() {
    if (this.disposed) return;
    try {
      // Announce which surface this UI is. The hub uses it to route a command to
      // exactly one client instead of executing it in every connected window
      // (which made a standalone /app tab answer Spotify-only tools and caused
      // duplicated side effects such as double captures / double loads).
      const surface = isSpicetifyAvailable() ? "spotify" : "web";
      const es = new EventSource(`${BRIDGE_URL}/agent/events?surface=${surface}`);
      this.es = es;

      es.addEventListener("connected", () => {
        this.onConnectionChange?.(true);
      });

      es.onmessage = async (ev) => {
        try {
          const cmd: AgentCommand = JSON.parse(ev.data);
          if (!cmd?.id || !cmd?.action) return;
          let result: Record<string, any>;
          try {
            const out = await this.handler(cmd.action, cmd.args || {});
            result = { ok: true, ...out };
          } catch (err) {
            const e = err as any;
            result = {
              ok: false,
              error: e?.message ? String(e.message) : String(err),
              ...(e?.code ? { code: String(e.code) } : {}),
              ...(e?.feature ? { feature: String(e.feature) } : {}),
              ...(e?.hint ? { hint: String(e.hint) } : {}),
              ...(e?.details && typeof e.details === "object" ? { details: e.details } : {}),
            };
          }
          await fetch(`${BRIDGE_URL}/agent/result/${cmd.id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(result),
          });
        } catch {
          // Ignore malformed event
        }
      };

      es.onerror = () => {
        this.onConnectionChange?.(false);
        if (this.es === es) {
          es.close();
          this.es = null;
        }
        if (!this.disposed && this.reconnectTimer === null) {
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 3500);
        }
      };
    } catch {
      this.onConnectionChange?.(false);
    }
  }
}
