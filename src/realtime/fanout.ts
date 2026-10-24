import type { Logger } from "@/lib/logger";
import { withTimeout } from "@/lib/with-timeout";
import type { Moment, EngineEvent } from "@/engine";
import type { Room } from "@/modules/rooms/rooms.types";
import type { MatchRecord } from "@/modules/game/game.types";

export type FanoutEvent =
    | {
          kind: "room";
          code: string;
          room: Room | null;
      }
    | {
          kind: "game";
          code: string;
          record: MatchRecord;
          events: EngineEvent[];
          moments: Moment[];
      }
    | {
          kind: "message";
          code: string;
          message: object;
      }
    | {
          kind: "kick";
          code: string;
          playerId: string;
      }
    | {
          kind: "signedOut";
          playerId: string;
      };

export interface Fanout {
    publish: (event: FanoutEvent) => void;
    subscribe: (deliver: (event: FanoutEvent) => void) => Promise<void>;
    ping: () => Promise<void>;
    close: () => Promise<void>;
}

type Listener = (message: string, channel: string) => void;

export interface FanoutPublisher {
    readonly connected: boolean;
    connect: () => Promise<void>;
    publish: (channel: string, message: string) => Promise<number>;
}

export interface FanoutSubscriber {
    readonly connected: boolean;
    connect: () => Promise<void>;
    onconnect: (() => void) | null;
    subscribe: (channel: string, listener: Listener) => Promise<number>;
    unsubscribe: (channel: string, listener: Listener) => Promise<void>;
    ping: () => Promise<string>;
}

interface Envelope {
    from: string;
    event: FanoutEvent;
}

interface Deps {
    publisher: FanoutPublisher;
    subscriber: FanoutSubscriber;
    logger: Logger;
    channel?: string;
    instanceId?: string;
}

const CHANNEL = "realtime:rooms";

function parseEnvelope(raw: string): Envelope | null {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) return null;
        if (!("from" in parsed) || !("event" in parsed)) return null;
        return parsed as Envelope;
    } catch {
        return null;
    }
}

export function createRedisFanout(deps: Deps): Fanout {
    const { publisher, subscriber, logger } = deps;
    const channel = deps.channel ?? CHANNEL;
    const instanceId = deps.instanceId ?? crypto.randomUUID();
    let listener: Listener | null = null;
    let live = false;
    let closed = false;

    async function send(payload: string) {
        if (!publisher.connected) await publisher.connect();
        await withTimeout(publisher.publish(channel, payload), 2000, "Fan-out publish");
    }

    let attaching: Promise<void> | null = null;
    const forget = (current: Listener) =>
        Promise.resolve()
            .then(() => subscriber.unsubscribe(channel, current))
            .catch(() => undefined);

    async function subscribeOnce(current: Listener) {
        live = false;
        if (!subscriber.connected) await subscriber.connect();
        await forget(current);
        await withTimeout(subscriber.subscribe(channel, current), 2000, "Fan-out subscribe");
        live = true;
    }

    function attach(): Promise<void> {
        if (!listener || closed) return Promise.resolve();
        attaching ??= subscribeOnce(listener).finally(() => {
            attaching = null;
        });
        return attaching;
    }

    return {
        publish(event) {
            if (closed) return;
            send(JSON.stringify({ from: instanceId, event })).catch((error: unknown) => {
                const message = error instanceof Error ? error.message : "unknown error";
                logger.warn({ kind: event.kind, err: { message } }, "Fan-out publish failed");
            });
        },
        async subscribe(deliver) {
            listener = (raw) => {
                const envelope = parseEnvelope(raw);
                if (!envelope || envelope.from === instanceId) return;
                deliver(envelope.event);
            };
            subscriber.onconnect = () => {
                attach().catch((error: unknown) => {
                    const message = error instanceof Error ? error.message : "unknown error";
                    logger.error({ err: { message } }, "Fan-out resubscribe failed");
                });
            };
            await attach();
        },
        async ping() {
            if (closed) throw new Error("Fan-out is closed");
            if (!listener) throw new Error("Fan-out isn't subscribed");
            if (!live) await attach();
            await withTimeout(subscriber.ping(), 2000, "Fan-out ping");
        },
        async close() {
            closed = true;
            subscriber.onconnect = null;
            if (listener) await forget(listener);
            listener = null;
        },
    };
}
