// Search over the books: the reference entries by name, alias and address, and every section by its headings
// and text. Small enough (a few thousand sections) to do by scanning, so there's no index to build or keep.

import { Book, DocEntry, DocTarget, EntryKind, Section } from "./types";

export interface SearchResult {
    /** An entry, or a section of a chapter. */
    type: "entry" | "section";
    title: string;
    /** Where it is: the chapter and headings above it, or the entry's kind and address. */
    detail: string;
    /** A line of text to show under it. */
    description?: string;
    target: DocTarget;
    entry?: DocEntry;
    section?: Section;
    score: number;
}

export interface LookupQuery {
    name?: string;
    address?: number;
    kind?: EntryKind | EntryKind[];
}

interface IndexedSection {
    book: Book;
    chapterId: string;
    chapterTitle: string;
    section: Section;
    title: string;
    titleLower: string;
    pathLower: string;
    textLower: string;
}

export const kindNames: Record<EntryKind, string> = {
    kernal: "KERNAL",
    math: "Math library",
    basic: "BASIC",
    vera: "VERA register",
    io: "I/O",
    memory: "Memory",
    opcode: "65C02",
    other: "Reference",
};

export class DocIndex {
    private readonly sections: IndexedSection[] = [];
    private readonly entries: DocEntry[] = [];

    constructor(readonly books: Book[]) {
        for (const book of books) {
            this.entries.push(...book.entries);
            for (const chapter of book.chapters)
                for (const section of chapter.sections) {
                    const title = section.path[section.path.length - 1] ?? chapter.title;
                    this.sections.push({
                        book, chapterId: chapter.id, chapterTitle: chapter.title, section, title,
                        titleLower: title.toLowerCase(),
                        pathLower: section.path.join(" ").toLowerCase(),
                        textLower: section.text.toLowerCase(),
                    });
                }
        }
    }

    get allEntries(): readonly DocEntry[] {
        return this.entries;
    }

    /** Entries that are exactly this name or address, best first. */
    lookup(query: LookupQuery): DocEntry[] {
        const kinds = query.kind === undefined ? undefined : Array.isArray(query.kind) ? query.kind : [query.kind];
        const pool = kinds ? this.entries.filter(e => kinds.includes(e.kind)) : this.entries;

        if (query.address !== undefined)
            return byAddress(pool, query.address);

        const name = query.name?.trim();
        if (!name)
            return [];
        const address = parseAddressText(name);
        if (address !== undefined)
            return byAddress(pool, address);

        for (const candidate of nameVariants(name)) {
            const found = pool.filter(e => matchesName(e, candidate));
            if (found.length)
                return found.sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
        }
        return [];
    }

    /** The best name for an address: a routine or register at it, else the smallest memory range holding it. */
    addressName(address: number): DocEntry | undefined {
        return byAddress(this.entries, address)[0];
    }

    search(text: string, limit = 50): SearchResult[] {
        const query = text.trim().toLowerCase();
        if (!query)
            return [];
        const words = query.split(/[^\p{L}\p{N}$#_]+/u).filter(w => w);
        if (!words.length)
            return [];

        const results: SearchResult[] = [];

        const address = parseAddressText(query);
        const exact = address !== undefined ? byAddress(this.entries, address) : [];
        exact.forEach((e, i) => results.push(entryResult(e, 1000 - i)));

        for (const e of this.entries) {
            if (exact.includes(e))
                continue;
            const score = scoreEntry(e, query, words);
            if (score > 0)
                results.push(entryResult(e, score));
        }

        for (const s of this.sections) {
            const score = scoreSection(s, query, words);
            if (score > 0)
                results.push({
                    type: "section",
                    title: s.title,
                    detail: s.section.path.length > 1 ? [s.chapterTitle, ...s.section.path.slice(1, -1)].join(" › ") : s.chapterTitle,
                    description: snippet(s.section.text, words),
                    target: { book: s.book.id, chapter: s.chapterId, anchor: s.section.anchor },
                    section: s.section,
                    score,
                });
        }

        results.sort((a, b) => b.score - a.score);
        return results.slice(0, limit);
    }
}

function entryResult(e: DocEntry, score: number): SearchResult {
    return {
        type: "entry",
        title: e.aliases?.length && e.kind === "kernal" ? `${e.name} (${e.aliases.join(", ")})` : e.name,
        detail: describeEntry(e),
        description: e.summary,
        target: e.target,
        entry: e,
        score,
    };
}

export function describeEntry(e: DocEntry): string {
    const parts = [kindNames[e.kind]];
    if (e.address !== undefined)
        parts.push(formatAddress(e.address, e.addressEnd));
    return parts.join(" · ");
}

export function formatAddress(address: number, end?: number): string {
    const h = (n: number) => "$" + n.toString(16).toUpperCase().padStart(n > 0xffff ? 6 : n > 0xff || end !== undefined ? 4 : 2, "0");
    return end !== undefined && end !== address ? `${h(address)}-${h(end)}` : h(address);
}

function scoreEntry(e: DocEntry, query: string, words: string[]): number {
    const names = [e.name, ...(e.aliases ?? [])].map(n => n.toLowerCase());
    let score = 0;
    if (names.includes(query))
        score = 500;
    else if (names.some(n => n.startsWith(query)))
        score = 200;
    else if (query.length >= 3 && names.some(n => n.includes(query)))
        score = 80;

    // words of a longer query against the summary
    if (words.length > 1 || !score) {
        const summary = e.summary.toLowerCase();
        const hits = words.filter(w => summary.includes(w) || names.some(n => n.includes(w))).length;
        if (hits === words.length)
            score += 20 + hits * 5;
    }
    return score;
}

function scoreSection(s: IndexedSection, query: string, words: string[]): number {
    let score = 0;
    for (const w of words) {
        let ws = 0;
        if (s.titleLower === w)
            ws += 40;
        else if (wordIn(s.titleLower, w))
            ws += 25;
        else if (s.titleLower.includes(w))
            ws += 12;
        if (s.pathLower.includes(w))
            ws += 4;
        const count = countOf(s.textLower, w, 5);
        ws += count * 2;
        if (!ws)
            return 0; // every word has to be somewhere
        score += ws;
    }
    if (words.length > 1) {
        if (s.titleLower.includes(query))
            score += 40;
        else if (s.textLower.includes(query))
            score += 15;
    }
    if (s.titleLower === query)
        score += 60;
    return score;
}

function wordIn(text: string, word: string): boolean {
    let i = text.indexOf(word);
    while (i >= 0) {
        const before = i === 0 || !/[\p{L}\p{N}_]/u.test(text[i - 1]);
        const after = i + word.length >= text.length || !/[\p{L}\p{N}_]/u.test(text[i + word.length]);
        if (before && after)
            return true;
        i = text.indexOf(word, i + 1);
    }
    return false;
}

function countOf(text: string, word: string, max: number): number {
    let n = 0;
    let i = text.indexOf(word);
    while (i >= 0 && n < max) {
        n++;
        i = text.indexOf(word, i + word.length);
    }
    return n;
}

/** A piece of the text around the first word found. */
export function snippet(text: string, words: string[], length = 120): string {
    const lower = text.toLowerCase();
    let at = -1;
    for (const w of words) {
        at = lower.indexOf(w);
        if (at >= 0)
            break;
    }
    if (at < 0)
        return text.length > length ? text.substring(0, length).trimEnd() + "…" : text;
    const start = Math.max(0, at - 30);
    const piece = text.substring(start, start + length).trim();
    return (start > 0 ? "…" : "") + piece + (start + length < text.length ? "…" : "");
}

function matchesName(e: DocEntry, name: string): boolean {
    const n = name.toLowerCase();
    return e.name.toLowerCase() === n || (e.aliases ?? []).some(a => a.toLowerCase() === n);
}

/** The name as given, then without a VERA_ prefix or a leading dot, which assemblers and C headers add. */
function nameVariants(name: string): string[] {
    const variants = [name];
    const add = (v: string) => {
        if (v && !variants.includes(v))
            variants.push(v);
    };
    add(name.replace(/^\./, ""));
    add(name.replace(/^VERA_?/i, ""));
    add(name.replace(/^VERA_?/i, "").replace(/_?(LOW|LO)$/i, "_L").replace(/_?(MID)$/i, "_M").replace(/_?(HIGH|HI)$/i, "_H"));
    return variants;
}

function byAddress(entries: DocEntry[], address: number): DocEntry[] {
    const exact = entries.filter(e => e.address === address && (e.addressEnd === undefined || e.addressEnd === e.address || e.kind !== "memory" && e.kind !== "io"));
    exact.sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    const ranges = entries
        .filter(e => !exact.includes(e) && e.address !== undefined && e.addressEnd !== undefined && e.address <= address && address <= e.addressEnd)
        .sort((a, b) => (a.addressEnd! - a.address!) - (b.addressEnd! - b.address!));
    return [...exact, ...ranges];
}

function kindRank(kind: EntryKind): number {
    return ["kernal", "math", "vera", "basic", "opcode", "memory", "io", "other"].indexOf(kind);
}

/** $FFD2, 0xFFD2 or FFD2h as a number; plain digits aren't taken as an address. */
export function parseAddressText(text: string): number | undefined {
    const t = text.trim();
    const m = /^(?:\$|0x|&h)([0-9a-f]{1,6})$/i.exec(t) ?? /^([0-9a-f]{1,6})h$/i.exec(t);
    return m ? parseInt(m[1], 16) : undefined;
}
