export type RngState = [number, number, number, number];

const rotl = (x: number, k: number) => ((x << k) | (x >>> (32 - k))) >>> 0;

export function seedRng(seed: string): RngState {
    let h1 = 1779033703;
    let h2 = 3144134277;
    let h3 = 1013904242;
    let h4 = 2773480762;
    for (let i = 0; i < seed.length; i++) {
        const k = seed.charCodeAt(i);
        h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
        h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
        h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
        h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    const state: RngState = [(h1 ^ h2 ^ h3 ^ h4) >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
    return state.every((word) => word === 0) ? [1, 2, 3, 4] : state;
}

export function nextFloat(state: RngState): [number, RngState] {
    const [s0, s1, s2, s3] = state;
    const result = rotl(Math.imul(s1, 5) >>> 0, 7);
    const output = Math.imul(result, 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    let n2 = (s2 ^ s0) >>> 0;
    let n3 = (s3 ^ s1) >>> 0;
    const n1 = (s1 ^ n2) >>> 0;
    const n0 = (s0 ^ n3) >>> 0;
    n2 = (n2 ^ t) >>> 0;
    n3 = rotl(n3, 11);
    return [output / 4294967296, [n0, n1, n2, n3]];
}

export function shuffle<T>(items: readonly T[], state: RngState): [T[], RngState] {
    const result = [...items];
    let rng = state;
    for (let i = result.length - 1; i > 0; i--) {
        const [roll, next] = nextFloat(rng);
        rng = next;
        const j = Math.floor(roll * (i + 1));
        [result[i], result[j]] = [result[j] as T, result[i] as T];
    }
    return [result, rng];
}

export function pickIndex(length: number, state: RngState): [number, RngState] {
    const [roll, next] = nextFloat(state);
    return [Math.floor(roll * length), next];
}
