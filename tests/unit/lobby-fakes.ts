import type { KickList } from "@/modules/rooms/repository/rooms";
import type { EmoteCooldowns } from "@/modules/emotes/repository/emotes";
import type { FanoutPublisher, FanoutSubscriber } from "@/realtime/fanout";
import type { JoinFailureRepository } from "@/realtime/repository/join-failures";

export function memoryJoinFailures(): JoinFailureRepository {
    const counts = new Map<string, number>();
    return {
        count: (id) => Promise.resolve(counts.get(id) ?? 0),
        record: (id) => Promise.resolve(void counts.set(id, (counts.get(id) ?? 0) + 1)),
    };
}

export function memoryKickList(): KickList & {
    ttls: number[];
} {
    const kicked = new Set<string>();
    const ttls: number[] = [];
    return {
        ttls,
        add(code, id, ttl) {
            kicked.add(`${code}:${id}`);
            ttls.push(ttl);
            return Promise.resolve();
        },
        has: (code, id) => Promise.resolve(kicked.has(`${code}:${id}`)),
    };
}

export function memoryCooldowns(clock: { now: number }): EmoteCooldowns {
    const until = new Map<string, number>();
    return {
        take(code, id, ms) {
            const key = `${code}:${id}`;
            if ((until.get(key) ?? 0) > clock.now) return Promise.resolve(false);
            until.set(key, clock.now + ms);
            return Promise.resolve(true);
        },
    };
}

type Listener = (message: string, channel: string) => void;

export interface FakeSubscriber extends FanoutSubscriber {
    listeners: Listener[];
    subscribed: boolean;
    failNextSubscribe: boolean;
    drop: () => void;
}

export function memoryPubSub() {
    const subscribers: FakeSubscriber[] = [];
    const publisher: FanoutPublisher = {
        connected: true,
        connect: () => Promise.resolve(),
        publish(channel, message) {
            const live = subscribers.filter((s) => s.subscribed);
            for (const sub of live)
                for (const listener of sub.listeners) listener(message, channel);
            return Promise.resolve(live.length);
        },
    };

    function subscriber(): FakeSubscriber {
        const sub: FakeSubscriber = {
            connected: true,
            listeners: [],
            subscribed: false,
            failNextSubscribe: false,
            onconnect: null,
            connect: () => Promise.resolve(),
            subscribe(_channel, listener) {
                if (sub.failNextSubscribe) {
                    sub.failNextSubscribe = false;
                    return Promise.reject(new Error("Connection refused"));
                }
                sub.listeners.push(listener);
                sub.subscribed = true;
                return Promise.resolve(1);
            },
            unsubscribe(_channel, listener) {
                sub.listeners = sub.listeners.filter((l) => l !== listener);
                if (sub.listeners.length === 0) sub.subscribed = false;
                return Promise.resolve();
            },
            ping: () => Promise.resolve("PONG"),
            drop() {
                sub.subscribed = false;
                sub.onconnect?.();
            },
        };
        subscribers.push(sub);
        return sub;
    }

    return { publisher, subscriber };
}
