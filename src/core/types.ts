// The shapes shared by the parser, the search and the API. Nothing here touches VS Code, so the tests can use it.

/** What an entry is. The language extensions pass this to lookup, as they know what the word under the cursor is. */
export type EntryKind =
    | "kernal"      // a KERNAL API routine (CHROUT, memory_fill)
    | "math"        // a math library routine (AYINT, FADD)
    | "basic"       // a BASIC statement, function or operator (POKE, CHR$)
    | "vera"        // a VERA register ($9F20 ADDRx_L)
    | "io"          // another I/O register or range (VIA, YM2151)
    | "memory"      // a memory map entry (zero page registers, RAM banks)
    | "opcode"      // a 65C02 instruction (LDA, BBRx)
    | "other";      // from a contributed doc set

/** Where something is in the docs: a book, one of its chapters, and optionally a heading anchor in it. */
export interface DocTarget {
    book: string;
    chapter: string;
    anchor?: string;
}

export interface DocEntry {
    kind: EntryKind;
    /** The name as the docs write it (CHROUT, ADDRx_L, POKE). */
    name: string;
    /** Other names it's known by, eg the DCSEL variants of a VERA register, or CHRIN for BASIN. */
    aliases?: string[];
    /** Its address, for routines and registers. */
    address?: number;
    /** The last address, for a range ($0400-$07FF). */
    addressEnd?: number;
    /** A one line description. */
    summary: string;
    /** A call signature or a BASIC format line, if the docs give one. */
    signature?: string;
    /** Other facts from the docs' tables, in the order they're given: Inputs, Affects, Origin, Type, Bits and so on. */
    details?: [string, string][];
    /** The full entry in the docs. */
    target: DocTarget;
}

export interface Heading {
    level: number;
    text: string;
    anchor: string;
}

export interface Chapter {
    /** Unique in its book, used in targets and links. */
    id: string;
    title: string;
    /** The source file, relative to the book's folder. */
    file: string;
    /** The rendered page. Images are relative to the book's folder (see Book.root). */
    html: string;
    headings: Heading[];
    /** The plain text under each heading, for search: one item per heading, plus the text before the first. */
    sections: Section[];
}

export interface Section {
    anchor?: string;
    /** The headings above it, outermost first, ending with its own. */
    path: string[];
    text: string;
}

export interface Book {
    id: string;
    title: string;
    /** Where it came from, shown under each page (eg "x16-docs r49"). */
    source?: string;
    /** A link to the original, to show beside it. */
    sourceUrl?: string;
    /** The folder its files are in. */
    root: string;
    chapters: Chapter[];
    entries: DocEntry[];
}
