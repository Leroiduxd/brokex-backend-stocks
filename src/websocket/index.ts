import { EventEmitter } from "node:events";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import { stringifyWithBigInt } from "../utils/math.js";
import type { Logger } from "../utils/logger.js";

export type WsEventTopic =
  | "vault:update"
  | "fifo:update"
  | "position:update"
  | "order:new"
  | "order:executed"
  | "order:cancelled"
  | "liquidation:new"
  | "activity:new"
  | "market:quote:update"
  | "market:pool:update"
  | "news:new"
  | "news:alert"
  | "keeper:status"
  | "paymaster:status"
  | "paymaster:operation"
  | "bot:status"
  | "system:health";

export class RealtimeEventBus extends EventEmitter {
  private readonly clients = new Set<{ socket: WebSocket; topics: Set<string> | null }>();

  constructor(private readonly logger: Logger) {
    super();
  }

  broadcast(topic: WsEventTopic, payload: unknown) {
    const message = stringifyWithBigInt({
      type: topic,
      timestamp: Math.floor(Date.now() / 1000),
      data: payload,
    });

    this.emit(topic, payload);

    for (const client of this.clients) {
      if (client.socket.readyState !== 1) continue;
      if (client.topics && !client.topics.has(topic) && !client.topics.has("*")) continue;
      try {
        client.socket.send(message);
      } catch (err) {
        this.logger.debug({ err }, "WebSocket send failed");
      }
    }
  }

  registerRoutes(app: FastifyInstance) {
    app.get("/ws", { websocket: true }, (socket) => {
      const clientRecord: { socket: WebSocket; topics: Set<string> | null } = {
        socket,
        topics: null, // null = receive all targeted updates
      };
      this.clients.add(clientRecord);

      socket.send(
        JSON.stringify({
          type: "connected",
          timestamp: Math.floor(Date.now() / 1000),
          data: { message: "Subscribed to Brokex V1 real-time stream" },
        })
      );

      socket.on("message", (raw: Buffer) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            action?: string;
            topics?: string[];
          };
          if (msg.action === "subscribe" && Array.isArray(msg.topics)) {
            clientRecord.topics = new Set(msg.topics);
          } else if (msg.action === "unsubscribe") {
            clientRecord.topics = null;
          }
        } catch {
          // ignore malformed client messages
        }
      });

      socket.on("close", () => {
        this.clients.delete(clientRecord);
      });
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }
}
