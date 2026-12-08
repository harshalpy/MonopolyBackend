import { usePlays } from "./plays";
import { cardById } from "../catalogue/cards";
import { DISTRICTS } from "../catalogue/districts";
import { fail, emit, player, type Draft } from "../draft";
import { canBe, findSet, isComplete, placeProperty } from "../sets";
import type { Intent, CardId, PlayerState, PropertySet } from "../types";

export type UpgradeKind = "storefront" | "skyscraper";

export function upgradeKind(cardId: CardId): UpgradeKind | null {
    const card = cardById(cardId);
    if (card.type !== "action") return null;
    return card.action === "storefront" || card.action === "skyscraper" ? card.action : null;
}

export function upgradeBlocker(set: PropertySet, kind: UpgradeKind): string | null {
    if (!isComplete(set)) return "Upgrades go on your own complete sets";
    if (!DISTRICTS[set.district].upgradable) return "This district can't be upgraded";
    if (kind === "storefront" && set.storefront) return "This set already has a Storefront";
    if (kind === "skyscraper" && (!set.storefront || set.skyscraper)) {
        return "A Skyscraper needs a Storefront and no Skyscraper yet";
    }
    return null;
}

export function attachUpgrade(set: PropertySet | undefined, kind: UpgradeKind, cardId: CardId) {
    if (!set) fail("SET_NOT_COMPLETE", "Upgrades go on your own complete sets");
    const blocker = upgradeBlocker(set, kind);
    if (blocker) fail(isComplete(set) ? "ILLEGAL_TARGET" : "SET_NOT_COMPLETE", blocker);
    set[kind] = cardId;
    return set;
}

const upgradeHolder = (owner: PlayerState, cardId: CardId, kind: UpgradeKind) =>
    owner.sets.find((set) => set[kind] === cardId);

function takeFromBank(owner: PlayerState, cardId: CardId) {
    const index = owner.bank.indexOf(cardId);
    if (index === -1) fail("CARD_NOT_IN_BANK", `${cardId} isn't in your bank`);
    owner.bank.splice(index, 1);
}

export function place(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "place";
        }
    >
) {
    const owner = player(draft, seat);
    takeFromBank(owner, intent.cardId);
    const kind = upgradeKind(intent.cardId);
    let set: PropertySet;
    let asDistrict = intent.asDistrict ?? null;
    if (kind) {
        set = attachUpgrade(
            intent.setId ? findSet(owner, intent.setId) : undefined,
            kind,
            intent.cardId
        );
        asDistrict = null;
    } else if (cardById(intent.cardId).type === "wild") {
        if (!asDistrict || !canBe(intent.cardId, asDistrict)) {
            fail("ILLEGAL_DISTRICT", "Pick a district this wild can be part of");
        }
        set = placeProperty(draft, owner, { cardId: intent.cardId, asDistrict }, intent.setId);
    } else {
        fail("ILLEGAL_PLAY", "Only Storefronts, Skyscrapers and Twin Wilds can leave the bank");
    }
    usePlays(draft);
    emit(draft, { type: "bank.placed", seat, cardId: intent.cardId, setId: set.id, asDistrict });
}

function takeUpgrade(owner: PlayerState, cardId: CardId) {
    const kind = upgradeKind(cardId);
    const from = kind ? upgradeHolder(owner, cardId, kind) : undefined;
    if (!kind || !from) fail("CARD_NOT_ON_TABLE", "Only upgrades on your own sets can move");
    if (kind === "storefront" && from.skyscraper) {
        fail("ILLEGAL_PLAY", "Move the Skyscraper off this set before its Storefront");
    }
    from[kind] = null;
    return { kind, from };
}

export function moveUpgrade(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "moveUpgrade";
        }
    >
) {
    const owner = player(draft, seat);
    const { kind, from } = takeUpgrade(owner, intent.cardId);
    const to = findSet(owner, intent.setId);
    if (!to || to.id === from.id) fail("ILLEGAL_TARGET", "Pick another of your complete sets");
    attachUpgrade(to, kind, intent.cardId);
    usePlays(draft);
    emit(draft, {
        type: "upgrade.moved",
        seat,
        cardId: intent.cardId,
        fromSetId: from.id,
        setId: to.id,
    });
}

export function bankUpgrade(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "bankUpgrade";
        }
    >
) {
    const owner = player(draft, seat);
    const { from } = takeUpgrade(owner, intent.cardId);
    usePlays(draft);
    owner.bank.push(intent.cardId);
    emit(draft, {
        type: "upgrade.banked",
        seat,
        cardId: intent.cardId,
        fromSetId: from.id,
    });
}
