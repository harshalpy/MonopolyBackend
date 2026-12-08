export const BOT_CAST = [
    { name: "Ava", image: "/bots/ava.jpg" },
    { name: "Max", image: "/bots/max.jpg" },
    { name: "Rio", image: "/bots/rio.jpg" },
    { name: "Juno", image: "/bots/juno.jpg" },
    { name: "Kai", image: "/bots/kai.jpg" },
    { name: "Nova", image: "/bots/nova.jpg" },
    { name: "Orion", image: "/bots/orion.jpg" },
    { name: "Lux", image: "/bots/lux.jpg" },
    { name: "Ivy", image: "/bots/ivy.jpg" },
    { name: "Zed", image: "/bots/zed.jpg" },
] as const;

export type BotName = (typeof BOT_CAST)[number]["name"];

export function castMember(name: BotName): {
    name: string;
    image: string;
} {
    const found = BOT_CAST.find((bot) => bot.name === name);
    if (!found) throw new Error(`No bot named ${name}`);
    return { name: found.name, image: found.image };
}
