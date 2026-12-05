// Reads the reference entries out of the X16 docs: the KERNAL and math library tables, the BASIC keyword table,
// the VERA register tables, the 65C02 instructions and the memory map. Each extractor works on one chapter, which
// it knows by its file name, and gives up quietly if the chapter has changed shape: the book still reads fine,
// it just has fewer entries.

import { BookOptions, ChapterSource, decodeEntities, htmlText, parseBook } from "./parse";
import { Book, DocEntry } from "./types";

export const x16IndexFile = "Commander X16 Programmer's Reference Guide.md";

export function parseX16Book(options: Omit<BookOptions, "indexFile" | "id" | "title"> & { id?: string; title?: string }): Book {
    const files = options.files.filter(f => !/^readme\.md$/i.test(f.file));
    const { book, sources } = parseBook({
        ...options,
        id: options.id ?? "x16",
        title: options.title ?? "Commander X16 Reference",
        files,
        indexFile: files.some(f => f.file === x16IndexFile) ? x16IndexFile : undefined,
    });
    if (book.chapters.length && book.chapters[0].file === x16IndexFile)
        book.chapters[0].title = "Contents";
    book.entries = extractX16Entries(book.id, sources);
    return book;
}

export function extractX16Entries(bookId: string, sources: ChapterSource[]): DocEntry[] {
    const entries: DocEntry[] = [];
    for (const s of sources) {
        const file = s.chapter.file;
        if (/KERNAL\.md$/i.test(file)) {
            const routines = kernal(bookId, s);
            const names = new Set(routines.flatMap(e => [e.name, ...(e.aliases ?? [])]).map(n => n.toLowerCase()));
            entries.push(...routines);
            // the chapter lists the routines again as "$FEE4: `memory_fill` - ...", so only keep the vectors
            entries.push(...vectors(bookId, s).filter(e => !names.has(e.name.toLowerCase())));
        } else if (/Math Library\.md$/i.test(file))
            entries.push(...math(bookId, s));
        else if (/- BASIC\.md$/i.test(file))
            entries.push(...basic(bookId, s));
        else if (/VERA.*\.md$/i.test(file))
            entries.push(...vera(bookId, s));
        else if (/65C02 Processor\.md$/i.test(file))
            entries.push(...opcodes(bookId, s));
        else if (/Memory Map\.md$/i.test(file))
            entries.push(...memory(bookId, s));
    }
    return entries;
}

// ---- KERNAL ----

function kernal(bookId: string, s: ChapterSource): DocEntry[] {
    const rows = findTable(s, /^\|\s*Label\s*\|\s*Address\s*\|/i);
    const entries: DocEntry[] = [];
    const aliases: [string, string][] = [];
    for (const { cells, line } of rows) {
        if (cells.length < 4)
            continue;
        const name = cleanCell(cells[0]).replace(/[\s†‡*]+$/u, "");
        const address = parseAddress(cleanCell(cells[1]));
        const summary = cleanCell(cells[3]);
        if (!name || address === undefined)
            continue;

        const alias = /^Alias for `?(\w+)`?/i.exec(cells[3].trim());
        if (alias) {
            aliases.push([alias[1], name]);
            continue;
        }

        const anchor = headingFor(s, new RegExp(`^function name:\\s*${escapeRegex(name)}$`, "i"))
            ?? existingAnchor(s, linkAnchor(cells[0]))
            ?? anchorAt(s, line);
        const body = anchor ? sectionLines(s, anchor) : [];
        const signature = body.map(l => /^Signature:\s*(.+?)\s*$/.exec(l)?.[1]).find(x => x);

        const details: [string, string][] = [];
        addDetail(details, "Class", cleanCell(cells[2]));
        addDetail(details, "Inputs", cleanCell(cells[4] ?? ""));
        addDetail(details, "Affects", cleanCell(cells[5] ?? ""));
        addDetail(details, "Origin", cleanCell(cells[6] ?? ""));

        entries.push({
            kind: "kernal", name, address, summary,
            signature: signature ? decodeEntities(signature) : undefined,
            details,
            target: { book: bookId, chapter: s.chapter.id, anchor },
        });
    }
    for (const [of, alias] of aliases) {
        const target = entries.find(e => e.name.toLowerCase() === of.toLowerCase());
        if (target)
            (target.aliases ??= []).push(alias);
    }
    return entries;
}

/** The vector lines, eg "$0326-$0327: `IBSOUT` – Kernal CHROUT Routine". */
function vectors(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    s.lines.forEach((l, line) => {
        const m = /^\\?\$([0-9A-F]{4})(?:-\\?\$([0-9A-F]{4}))?:\s*`([^`]+)`\s*[–-]\s*(.+?)\s*$/i.exec(l);
        if (!m)
            return;
        entries.push({
            kind: "memory", name: m[3], address: parseInt(m[1], 16),
            addressEnd: m[2] ? parseInt(m[2], 16) : undefined,
            summary: cleanCell(m[4]),
            target: { book: bookId, chapter: s.chapter.id, anchor: anchorAt(s, line) },
        });
    });
    return entries;
}

// ---- math library ----

function math(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    for (const { cells, line } of findTables(s, /^\|\s*Address\s*\|\s*Symbol\s*\|/i)) {
        const address = parseAddress(cleanCell(cells[0] ?? ""));
        const name = cleanCell(cells[1] ?? "");
        if (address === undefined || !name)
            continue;
        entries.push({
            kind: "math", name, address, summary: cleanCell(cells[2] ?? ""),
            target: { book: bookId, chapter: s.chapter.id, anchor: anchorAt(s, line) },
        });
    }
    return entries;
}

// ---- BASIC ----

function basic(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    for (const { cells, line } of findTable(s, /^\|\s*Keyword\s*\|\s*Type\s*\|/i)) {
        const name = cleanCell(cells[0] ?? "");
        if (!name)
            continue;
        const anchor = headingFor(s, new RegExp(`^${escapeRegex(name)}$`, "i"), 3)
            ?? existingAnchor(s, linkAnchor(cells[0]))
            ?? anchorAt(s, line);

        const body = anchor ? sectionLines(s, anchor) : [];
        const formats = body.map(l => /\*\*FORMAT:\s*(.+?)\*\*/i.exec(l)?.[1]).filter((x): x is string => !!x).map(f => decodeEntities(f).trim());

        const parts = name.split(/[-/]|\s+/).filter(p => p && p !== name);
        const details: [string, string][] = [];
        addDetail(details, "Type", cleanCell(cells[1] ?? ""));
        addDetail(details, "Origin", cleanCell(cells[3] ?? ""));

        entries.push({
            kind: "basic", name,
            aliases: parts.length ? parts : undefined,
            summary: cleanCell(cells[2] ?? ""),
            signature: formats.length ? formats.join("\n") : undefined,
            details,
            target: { book: bookId, chapter: s.chapter.id, anchor },
        });
    }
    return entries;
}

// ---- VERA registers ----

function vera(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    const seen = new Set<string>();
    const text = s.text;
    for (const row of text.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...row[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)]
            .map(c => ({ span: Number(/colspan="?(\d+)/i.exec(c[1])?.[1] ?? 1), text: htmlText(c[2]).replace(/\s+/g, " ").trim() }));
        if (cells.length < 2 || !/^\$9F[0-9A-F]{2}$/i.test(cells[0].text))
            continue;

        const address = parseInt(cells[0].text.substring(1), 16);
        const nameCell = cells[1].text;
        const name = nameCell.split(" ")[0];
        const note = nameCell.substring(name.length).trim().replace(/^\((.*)\)$/, "$1");

        const index = row.index ?? 0;
        const before = text.substring(0, index);
        const openDetails = before.lastIndexOf("<details");
        const when = openDetails > before.lastIndexOf("</details>")
            ? htmlText(/<summary>([\s\S]*?)<\/summary>/i.exec(text.substring(openDetails, index))?.[1] ?? "").trim()
            : "";

        const key = `${address}|${name}|${when}`;
        if (seen.has(key))
            continue;
        seen.add(key);

        const bits: string[] = [];
        let bit = 7;
        for (const c of cells.slice(2)) {
            const top = bit, bottom = bit - c.span + 1;
            bit -= c.span;
            if (c.text && c.text !== "-")
                bits.push(`${top === bottom ? top : `${top}-${bottom}`}: ${c.text}`);
        }

        const aliases: string[] = [];
        if (/\bx=/.test(note) && name.includes("x")) {
            aliases.push(name.replace("x", "0"), name.replace("x", "1"), name.replace("x", ""));
        }

        const details: [string, string][] = [];
        addDetail(details, "When", when);
        addDetail(details, "Note", note);
        if (bits.length === 1 && bits[0].startsWith("7-0: "))
            addDetail(details, "Bits", bits[0].substring(5));
        else
            addDetail(details, "Bits", bits.join("; "));

        const line = before.split("\n").length - 1;
        entries.push({
            kind: "vera", name, address,
            aliases: aliases.length ? aliases : undefined,
            summary: bits.length === 1 ? bits[0].replace(/^7-0: /, "") : `VERA register${when ? ` (${when})` : ""}`,
            details,
            target: { book: bookId, chapter: s.chapter.id, anchor: anchorAt(s, line) },
        });
    }
    return entries;
}

// ---- 65C02 instructions ----

function opcodes(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    const start = s.headingLines.findIndex(h => /instructions by category/i.test(h.text));
    if (start < 0)
        return entries;
    const headings = s.headingLines.slice(start + 1);
    headings.forEach((h, i) => {
        if (h.level !== 3 || !/^([A-Z]{3}[a-z]?|Bcc)$/.test(h.text))
            return;
        const end = headings.find((x, j) => j > i && x.level <= 3)?.line ?? s.lines.length;
        const body = s.lines.slice(h.line + 1, end);

        let summary = "";
        let syntax = "";
        for (let j = 0; j < body.length; j++) {
            const l = body[j].trim();
            if (l.startsWith("```")) {
                const close = body.findIndex((x, k) => k > j && x.trim().startsWith("```"));
                if (!syntax)
                    syntax = body.slice(j + 1, close < 0 ? body.length : close).join("\n").trimEnd();
                j = close < 0 ? body.length : close;
            } else if (l && !summary && !l.startsWith("#"))
                summary = cleanCell(l);
        }

        const aliases: string[] = [];
        if (h.text === "Bcc")
            aliases.push("BCC", "BCS", "BEQ", "BMI", "BNE", "BPL", "BVC", "BVS");
        else if (h.text.endsWith("x"))
            for (let n = 0; n < 8; n++)
                aliases.push(h.text.substring(0, 3) + n);

        entries.push({
            kind: "opcode", name: h.text,
            aliases: aliases.length ? aliases : undefined,
            summary, signature: syntax || undefined,
            target: { book: bookId, chapter: s.chapter.id, anchor: h.anchor },
        });
    });
    return entries;
}

// ---- memory map ----

function memory(bookId: string, s: ChapterSource): DocEntry[] {
    const entries: DocEntry[] = [];
    for (const { cells, line } of findTables(s, /^\|\s*Address(es)?\s*\|/i)) {
        const range = /^\$([0-9A-F]{4})(?:\s*-\s*\$([0-9A-F]{4}))?$/i.exec(cleanCell(cells[0] ?? ""));
        if (!range)
            continue;
        const address = parseInt(range[1], 16);
        const addressEnd = range[2] ? parseInt(range[2], 16) : undefined;
        const summary = cleanCell(cells[1] ?? "").replace(/\s*Details$/, "");
        const target = { book: bookId, chapter: s.chapter.id, anchor: anchorAt(s, line) };
        const kind = address >= 0x9f00 && address <= 0x9fff ? "io" : "memory";
        entries.push({ kind, name: summary.replace(/\.$/, ""), address, addressEnd, summary, target });

        // the KERNAL's 16 bit registers, which code calls by name
        if (/registers r0-r15/i.test(summary) && addressEnd !== undefined)
            for (let r = 0; r < 16; r++)
                entries.push({
                    kind: "memory", name: `r${r}`, aliases: [`r${r}L`, `r${r}H`],
                    address: address + r * 2, addressEnd: address + r * 2 + 1,
                    summary: `KERNAL 16 bit register r${r} (r${r}L at $${hex(address + r * 2)}, r${r}H at $${hex(address + r * 2 + 1)})`,
                    target,
                });
    }
    return entries;
}

// ---- table and section helpers ----

interface Row {
    cells: string[];
    line: number;
}

/** The rows of the first pipe table whose header matches. */
function findTable(s: ChapterSource, header: RegExp): Row[] {
    const start = s.lines.findIndex(l => header.test(l));
    return start < 0 ? [] : tableAt(s, start);
}

/** The rows of every pipe table whose header matches. */
function findTables(s: ChapterSource, header: RegExp): Row[] {
    const rows: Row[] = [];
    s.lines.forEach((l, i) => {
        if (header.test(l))
            rows.push(...tableAt(s, i));
    });
    return rows;
}

function tableAt(s: ChapterSource, headerLine: number): Row[] {
    const rows: Row[] = [];
    for (let i = headerLine + 1; i < s.lines.length; i++) {
        const l = s.lines[i].trim();
        if (!l.startsWith("|"))
            break;
        if (/^\|[\s|:-]+$/.test(l))
            continue;
        rows.push({ cells: splitRow(l), line: i });
    }
    return rows;
}

export function splitRow(line: string): string[] {
    const cells: string[] = [];
    let cell = "";
    let code = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === "\\" && line[i + 1] === "|") {
            cell += "|";
            i++;
        } else if (c === "`") {
            code = !code;
            cell += c;
        } else if (c === "|" && !code) {
            cells.push(cell);
            cell = "";
        } else
            cell += c;
    }
    cells.push(cell);
    if (cells[0].trim() === "")
        cells.shift();
    if (cells.length && cells[cells.length - 1].trim() === "")
        cells.pop();
    return cells.map(c => c.trim());
}

/** A table cell's Markdown as plain text. */
export function cleanCell(cell: string): string {
    return decodeEntities(cell
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/<[^>]+>/g, "")
        .replace(/`/g, "")
        .replace(/\\([\\`*_{}\[\]()#+\-.!$|])/g, "$1")
        .replace(/\*\*|__/g, "")
        .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1$2"))
        .replace(/\s+/g, " ")
        .trim();
}

function linkAnchor(cell: string): string | undefined {
    return /\]\(#([^)\s"]+)/.exec(cell)?.[1];
}

function existingAnchor(s: ChapterSource, anchor: string | undefined): string | undefined {
    return anchor && s.chapter.headings.some(h => h.anchor === anchor) ? anchor : undefined;
}

function headingFor(s: ChapterSource, text: RegExp, level?: number): string | undefined {
    return s.chapter.headings.find(h => (level === undefined || h.level === level) && text.test(h.text))?.anchor;
}

/** The anchor of the heading a line is under. */
function anchorAt(s: ChapterSource, line: number): string | undefined {
    let anchor: string | undefined;
    for (const h of s.headingLines) {
        if (h.line > line)
            break;
        anchor = h.anchor;
    }
    return anchor;
}

/** The Markdown lines under a heading, up to the next heading. */
function sectionLines(s: ChapterSource, anchor: string): string[] {
    const i = s.headingLines.findIndex(h => h.anchor === anchor);
    if (i < 0)
        return [];
    const end = s.headingLines[i + 1]?.line ?? s.lines.length;
    return s.lines.slice(s.headingLines[i].line + 1, end);
}

function addDetail(details: [string, string][], name: string, value: string) {
    if (value && value !== "-" && value !== "–")
        details.push([name, value]);
}

export function parseAddress(text: string): number | undefined {
    const m = /^\$([0-9A-F]{1,6})$/i.exec(text.trim());
    return m ? parseInt(m[1], 16) : undefined;
}

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hex(n: number): string {
    return n.toString(16).toUpperCase().padStart(4, "0");
}
