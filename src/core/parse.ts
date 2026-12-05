// Turns a folder of Markdown files into a Book: each file a chapter, rendered to HTML with GitHub's heading
// anchors, links between files turned into links the reader follows, images pointed at the book's folder, and
// the text split up by heading for search.

import MarkdownIt from "markdown-it";
import { Slugger, slug } from "./slug";
import { Book, Chapter, Heading, Section } from "./types";

type Token = MarkdownIt.Token;

export interface SourceFile {
    /** Relative to the book's folder, with forward slashes. */
    file: string;
    text: string;
}

export interface BookOptions {
    id: string;
    title: string;
    root: string;
    source?: string;
    sourceUrl?: string;
    files: SourceFile[];
    /** The contents page: the first chapter, and the order of the rest is the order it links to them. If not given, index.md or README.md if there is one. */
    indexFile?: string;
}

/** What the entry extractors need from each chapter as well as the chapter: its Markdown, and where its headings are. */
export interface ChapterSource {
    chapter: Chapter;
    text: string;
    lines: string[];
    /** The headings with the line each is on, in order. */
    headingLines: (Heading & { line: number })[];
}

/** Placed before a relative image path; the reader swaps it for the book folder's webview URI. */
export const rootToken = "{{x16docs-root}}";

export function createMarkdown(): MarkdownIt {
    return new MarkdownIt({ html: true, linkify: false, typographer: false });
}

const md = createMarkdown();

export function parseBook(options: BookOptions): { book: Book; sources: ChapterSource[] } {
    const files = orderFiles(options.files, options.indexFile);

    // first pass: parse each file and give it an id, so links between files can be resolved in the second
    const parsed = files.map(f => {
        const env = {};
        const tokens = md.parse(f.text, env);
        return { file: f, env, tokens, title: firstHeading(tokens) ?? titleFromFile(f.file) };
    });

    const ids = new Slugger();
    const byFile = new Map<string, string>();
    const chapterIds = parsed.map(p => {
        const id = ids.next(p.title) || "chapter";
        byFile.set(normalisePath(p.file.file).toLowerCase(), id);
        return id;
    });

    const sources = parsed.map((p, i) => renderChapter(chapterIds[i], p.title, p.file, p.tokens, p.env, byFile));

    return {
        book: {
            id: options.id,
            title: options.title,
            source: options.source,
            sourceUrl: options.sourceUrl,
            root: options.root,
            chapters: sources.map(s => s.chapter),
            entries: [],
        },
        sources,
    };
}

function renderChapter(id: string, title: string, file: SourceFile, tokens: Token[], env: object, byFile: Map<string, string>): ChapterSource {
    const slugger = new Slugger();
    const headings: Heading[] = [];
    const headingLines: (Heading & { line: number })[] = [];
    const sections: Section[] = [];
    const path: { level: number; text: string }[] = [];
    let section: Section = { path: [], text: "" };
    const add = (text: string) => {
        if (text.trim())
            section.text += (section.text ? " " : "") + text.replace(/\s+/g, " ").trim();
    };

    const fileDir = dirOf(normalisePath(file.file));

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type === "heading_open") {
            const level = Number(t.tag.substring(1));
            const inline = tokens[i + 1];
            const text = inline?.type === "inline" ? inlineText(inline) : "";
            const anchor = slugger.next(text);
            t.attrSet("id", anchor);
            const heading = { level, text, anchor };
            headings.push(heading);
            headingLines.push({ ...heading, line: t.map ? t.map[0] : 0 });

            while (path.length && path[path.length - 1].level >= level)
                path.pop();
            path.push({ level, text });

            if (section.text || section.anchor)
                sections.push(section);
            section = { anchor, path: path.map(p => p.text), text: "" };

            if (inline?.type === "inline")
                rewriteInline(inline, fileDir, id, byFile);
            i++; // the heading's inline is done
            continue;
        }

        switch (t.type) {
            case "inline":
                rewriteInline(t, fileDir, id, byFile);
                add(inlineText(t));
                break;
            case "fence":
            case "code_block":
                add(t.content);
                break;
            case "html_block":
                add(htmlText(t.content));
                break;
        }
    }
    if (section.text || section.anchor)
        sections.push(section);

    let html = md.renderer.render(tokens, md.options, env);
    html = tidyHtml(html, fileDir, id, byFile);

    return {
        chapter: { id, title, file: file.file, html, headings, sections },
        text: file.text,
        lines: file.text.split(/\r?\n/),
        headingLines,
    };
}

/** The plain text of an inline token, as GitHub reads a heading for its anchor: text and code, no tags. */
export function inlineText(token: Token): string {
    let text = "";
    for (const c of token.children ?? []) {
        switch (c.type) {
            case "text":
            case "code_inline":
                text += c.content;
                break;
            case "softbreak":
            case "hardbreak":
                text += " ";
                break;
            case "image":
                text += c.children ? c.children.map(x => x.content).join("") : "";
                break;
        }
    }
    return text.trim();
}

function rewriteInline(token: Token, fileDir: string, chapterId: string, byFile: Map<string, string>) {
    for (const c of token.children ?? []) {
        if (c.type === "link_open") {
            const href = c.attrGet("href");
            if (href)
                linkAttributes(href, fileDir, chapterId, byFile).forEach(([k, v]) => c.attrSet(k, v));
        } else if (c.type === "image") {
            const src = c.attrGet("src");
            if (src && isRelative(src))
                c.attrSet("src", rootToken + "/" + joinPath(fileDir, src));
        }
    }
}

/** The data- attributes the reader's page uses to follow a link: a chapter and anchor, or an outside address. */
function linkAttributes(href: string, fileDir: string, chapterId: string, byFile: Map<string, string>): [string, string][] {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href))
        return [["data-external", href]];
    if (href.startsWith("#"))
        return [["data-chapter", chapterId], ["data-anchor", safeDecode(href.substring(1))]];

    const hash = href.indexOf("#");
    const filePart = safeDecode(hash < 0 ? href : href.substring(0, hash));
    const anchor = hash < 0 ? "" : safeDecode(href.substring(hash + 1));
    const target = byFile.get(joinPath(fileDir, filePart).toLowerCase());
    if (target)
        return anchor ? [["data-chapter", target], ["data-anchor", anchor]] : [["data-chapter", target]];
    return [["data-file", joinPath(fileDir, filePart)]];
}

/** Fixes up what markdown-it passes through untouched in raw HTML: images and links, and the PDF page breaks. */
function tidyHtml(html: string, fileDir: string, chapterId: string, byFile: Map<string, string>): string {
    html = html.replace(/<div class="page-break"><\/div>\s*/g, "");
    html = html.replace(/(<img\b[^>]*?\bsrc=")([^"]+)"/gi, (all, start, src) =>
        isRelative(src) && !src.startsWith(rootToken) ? `${start}${rootToken}/${joinPath(fileDir, src)}"` : all);
    html = html.replace(/<a\b([^>]*?)\bhref="([^"]+)"([^>]*)>/gi, (all, before, href, after) => {
        if (/\bdata-(chapter|external|file)=/.test(all))
            return all;
        const attrs = linkAttributes(decodeEntities(href), fileDir, chapterId, byFile)
            .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join("");
        return `<a${before}href="${href}"${after}${attrs}>`;
    });
    return html;
}

function firstHeading(tokens: Token[]): string | undefined {
    for (let i = 0; i < tokens.length; i++)
        if (tokens[i].type === "heading_open" && tokens[i].tag === "h1" && tokens[i + 1]?.type === "inline")
            return inlineText(tokens[i + 1]);
    return undefined;
}

function titleFromFile(file: string): string {
    const name = file.split("/").pop() ?? file;
    return name.replace(/\.md$/i, "");
}

/** The contents page first, then the files in the order it links to them, then the rest by name. */
function orderFiles(files: SourceFile[], indexFile?: string): SourceFile[] {
    const lower = (s: string) => normalisePath(s).toLowerCase();
    const index = indexFile !== undefined
        ? files.find(f => lower(f.file) === lower(indexFile))
        : files.find(f => /^(index|readme)\.md$/i.test(normalisePath(f.file)));

    const rest = files.filter(f => f !== index).sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }));
    if (!index)
        return rest;

    const linked: string[] = [];
    for (const m of index.text.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/gi))
        linked.push(lower(joinPath(dirOf(normalisePath(index.file)), safeDecode(m[1]))));

    const rank = (f: SourceFile) => {
        const n = linked.indexOf(lower(f.file));
        return n < 0 ? Number.MAX_SAFE_INTEGER : n;
    };
    rest.sort((a, b) => rank(a) - rank(b));
    return [index, ...rest];
}

// ---- small helpers ----

export function htmlText(html: string): string {
    return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " "));
}

export function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
        if (e[0] === "#")
            return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.substring(2), 16) : parseInt(e.substring(1), 10));
        const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", pi: "π" };
        return named[e.toLowerCase()] ?? all;
    });
}

function escapeAttr(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function isRelative(src: string): boolean {
    return !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(src) && !src.startsWith(rootToken);
}

function safeDecode(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

function normalisePath(p: string): string {
    return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function dirOf(p: string): string {
    const n = p.lastIndexOf("/");
    return n < 0 ? "" : p.substring(0, n);
}

function joinPath(dir: string, rel: string): string {
    const parts = (dir ? dir.split("/") : []).concat(normalisePath(rel).split("/"));
    const out: string[] = [];
    for (const p of parts) {
        if (p === "" || p === ".")
            continue;
        if (p === "..")
            out.pop();
        else
            out.push(p);
    }
    return out.join("/");
}

export { slug };
