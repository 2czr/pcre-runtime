export declare const digest: (s: string | Buffer) => string;
export type Embed = (text: string) => Promise<number[]>;
export declare function encoder(folder: string): Embed;
export type Candidate = {
    r: string;
    c: string;
    part: string;
    similarity: number;
    related: string[];
};
export declare function indexLabel(part: string): {
    text: string;
    folded: string;
};
export declare function rank(query: string, docs: (Candidate & {
    label?: ReturnType<typeof indexLabel>;
})[], embed?: Embed): Promise<[string, {
    score: number;
    c: string;
    channels: string[];
}][]>;
