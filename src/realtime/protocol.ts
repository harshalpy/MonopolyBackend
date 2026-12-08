import { z } from "zod";
import { CARDS, DISTRICT_IDS } from "@/engine";

const CARD_IDS = new Set(CARDS.map((card) => card.id));

const cardId = z.string().refine((id) => CARD_IDS.has(id), "isn't a card in the deck");

const district = z.enum(DISTRICT_IDS);

const seat = z.number().int().min(0).max(5);

export const intentSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bank"), cardId }),
    z.object({
        kind: z.literal("lay"),
        cardId,
        asDistrict: district,
        setId: z.string().max(64).optional(),
    }),
    z.object({
        kind: z.literal("moveWild"),
        cardId,
        asDistrict: district,
        setId: z.string().max(64).optional(),
    }),
    z.object({
        kind: z.literal("place"),
        cardId,
        setId: z.string().max(64).optional(),
        asDistrict: district.optional(),
    }),
    z.object({ kind: z.literal("moveUpgrade"), cardId, setId: z.string().max(64) }),
    z.object({ kind: z.literal("bankUpgrade"), cardId }),
    z.object({
        kind: z.literal("action"),
        cardId,
        targetSeat: seat.optional(),
        targetCardId: cardId.optional(),
        giveCardId: cardId.optional(),
        setId: z.string().max(64).optional(),
    }),
    z.object({
        kind: z.literal("rent"),
        cardId,
        district,
        targetSeat: seat.optional(),
        surgeCardIds: z.array(cardId).max(2).optional(),
    }),
    z.object({ kind: z.literal("respond"), targetSeat: seat, vetoCardId: cardId.optional() }),
    z.object({ kind: z.literal("pay"), cardIds: z.array(cardId).max(40) }),
    z.object({ kind: z.literal("discard"), cardIds: z.array(cardId).max(20) }),
    z.object({ kind: z.literal("endTurn") }),
]);

const settings = z
    .object({
        maxPlayers: z.number().int(),
        timeLimit: z.enum(["10m", "15m", "untilWin"]),
        turnSeconds: z.number().int().nullable(),
        responseSeconds: z.number().int(),
        teams: z.boolean(),
        setsToWin: z.number().int(),
        cashToWin: z.number().int(),
        visibility: z.enum(["public", "private"]),
    })
    .partial();

export const clientMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("room.join"), code: z.string().trim().toUpperCase().length(6) }),
    z.object({ type: z.literal("room.leave") }),
    z.object({ type: z.literal("room.addBot"), level: z.enum(["easy", "normal", "shark"]) }),
    z.object({ type: z.literal("room.removeSeat"), seat }),
    z.object({
        type: z.literal("room.moveSeat"),
        seat,
        team: z.union([z.literal(0), z.literal(1)]),
        swapWith: seat.optional(),
    }),
    z.object({ type: z.literal("room.settings"), settings }),
    z.object({ type: z.literal("room.start") }),
    z.object({ type: z.literal("room.ready"), ready: z.boolean() }),
    z.object({ type: z.literal("game.emote"), emote: z.string().trim().min(1).max(16) }),
    z.object({ type: z.literal("chat.send"), text: z.string().min(1).max(500) }),
    z.object({ type: z.literal("voice.join") }),
    z.object({ type: z.literal("voice.leave") }),
    z.object({ type: z.literal("voice.mute"), muted: z.boolean() }),
    z.object({
        type: z.literal("voice.signal"),
        toPlayerId: z.string().min(1).max(64),
        data: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("offer"), sdp: z.string().min(1).max(16_000) }),
            z.object({ kind: z.literal("answer"), sdp: z.string().min(1).max(16_000) }),
            z.object({ kind: z.literal("ice"), candidate: z.string().min(1).max(4_000) }),
            z.object({ kind: z.literal("bye") }),
        ]),
    }),
    z.object({ type: z.literal("intent"), intent: intentSchema }),
    z.object({ type: z.literal("back") }),
    z.object({ type: z.literal("ping") }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

export const roomSettingsInputSchema = settings;
