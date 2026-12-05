import { test } from "node:test";
import * as assert from "node:assert/strict";
import { Slugger, slug } from "../core/slug";
import { parseBook, rootToken } from "../core/parse";
import { cleanCell, splitRow } from "../core/x16";
import { DocIndex, parseAddressText, formatAddress } from "../core/search";
import { entryMarkdown } from "../core/format";
import { Book } from "../core/types";

test("anchors are made like GitHub's", () => {
    assert.equal(slug("Chapter 9: VERA Programmer's Reference"), "chapter-9-vera-programmers-reference");
    assert.equal(slug("Function Name: BSOUT"), "function-name-bsout");
    assert.equal(slug("$9F20-$9F28"), "9f20-9f28");
    assert.equal(slug("BIN$"), "bin");
    assert.equal(slug("memory_fill"), "memory_fill");
    assert.equal(slug("I/O Area"), "io-area");
    const s = new Slugger();
    assert.equal(s.next("GET"), "get");
    assert.equal(s.next("GET#"), "get-1");
    assert.equal(s.next("Get"), "get-2");
});

test("chapters are ordered by the index and links between them are resolved", () => {
    const { book } = parseBook({
        id: "t", title: "Test", root: "/docs",
        indexFile: "index.md",
        files: [
            { file: "b.md", text: "# Bee\n\n## Part\n\nSee [a](a.md#top-thing) and [here](#part).\n" },
            { file: "a.md", text: "# Ay\n\n## Top Thing\n\n![pic](images/x.png)\n\n<img src=\"images/y.png\">\n\n[out](https://example.com)\n<div class=\"page-break\"></div>\n" },
            { file: "index.md", text: "# Contents\n\n* [Ay](a.md)\n* [Bee](b.md)\n" },
        ],
    });
    assert.deepEqual(book.chapters.map(c => c.id), ["contents", "ay", "bee"]);
    const bee = book.chapters[2];
    assert.match(bee.html, /data-chapter="ay" data-anchor="top-thing"/);
    assert.match(bee.html, /data-chapter="bee" data-anchor="part"/);
    assert.match(bee.html, /<h2 id="part">/);

    const ay = book.chapters[1];
    assert.ok(ay.html.includes(`src="${rootToken}/images/x.png"`));
    assert.ok(ay.html.includes(`src="${rootToken}/images/y.png"`));
    assert.match(ay.html, /data-external="https:\/\/example.com"/);
    assert.doesNotMatch(ay.html, /page-break/);
    assert.deepEqual(ay.sections.map(s => s.anchor), ["ay", "top-thing"]);
});

test("table rows split on pipes outside code", () => {
    assert.deepEqual(splitRow("| [`CHROUT`](#function-name-bsout) | `$FFD2` | a \\| b | `x|y` |"),
        ["[`CHROUT`](#function-name-bsout)", "`$FFD2`", "a | b", "`x|y`"]);
    assert.equal(cleanCell("[`CHROUT`](#function-name-bsout)"), "CHROUT");
    assert.equal(cleanCell("\\$9F00-\\$9F0F"), "$9F00-$9F0F");
    assert.equal(cleanCell("BIN&#36;"), "BIN$");
});

test("addresses", () => {
    assert.equal(parseAddressText("$FFD2"), 0xffd2);
    assert.equal(parseAddressText("0x9f20"), 0x9f20);
    assert.equal(parseAddressText("FFD2h"), 0xffd2);
    assert.equal(parseAddressText("1234"), undefined);
    assert.equal(parseAddressText("CHROUT"), undefined);
    assert.equal(formatAddress(0x02), "$02");
    assert.equal(formatAddress(0x9f20), "$9F20");
    assert.equal(formatAddress(0x9f00, 0x9f0f), "$9F00-$9F0F");
});

const tiny: Book = {
    id: "t", title: "T", root: "/", chapters: [{
        id: "k", title: "KERNAL", file: "k.md", html: "", headings: [],
        sections: [{ anchor: "sprites", path: ["KERNAL", "Sprites"], text: "Routines for sprites and their images." }],
    }],
    entries: [
        { kind: "kernal", name: "BSOUT", aliases: ["CHROUT"], address: 0xffd2, summary: "Write byte in A to default output.", target: { book: "t", chapter: "k" } },
        { kind: "vera", name: "ADDRx_L", aliases: ["ADDR0_L", "ADDR1_L", "ADDR_L"], address: 0x9f20, summary: "VRAM Address (7:0)", target: { book: "t", chapter: "k" } },
        { kind: "io", name: "VERA video controller", address: 0x9f20, addressEnd: 0x9f3f, summary: "VERA video controller", target: { book: "t", chapter: "k" } },
        { kind: "basic", name: "PRINT", summary: "Prints", target: { book: "t", chapter: "k" } },
    ],
};

test("lookup by name, alias, prefix forms and address", () => {
    const index = new DocIndex([tiny]);
    assert.equal(index.lookup({ name: "chrout" })[0]?.name, "BSOUT");
    assert.equal(index.lookup({ name: "VERA_ADDR_L" })[0]?.name, "ADDRx_L");
    assert.equal(index.lookup({ name: "VERA_ADDR0_L" })[0]?.name, "ADDRx_L");
    assert.equal(index.lookup({ name: "$FFD2" })[0]?.name, "BSOUT");
    assert.deepEqual(index.lookup({ address: 0x9f20 }).map(e => e.name), ["ADDRx_L", "VERA video controller"]);
    assert.equal(index.addressName(0x9f30)?.name, "VERA video controller");
    assert.equal(index.lookup({ name: "PRINT", kind: "kernal" }).length, 0);
    assert.equal(index.lookup({ name: "PRINT", kind: ["basic"] }).length, 1);
});

test("search finds entries before pages, and needs every word", () => {
    const index = new DocIndex([tiny]);
    const r = index.search("chrout");
    assert.equal(r[0].entry?.name, "BSOUT");
    assert.equal(index.search("sprites images")[0]?.title, "Sprites");
    assert.equal(index.search("sprites zebra").length, 0);
});

test("entry markdown", () => {
    const md = entryMarkdown(tiny.entries[0], { link: "command:x16docs.show?x" });
    assert.match(md, /^\*\*BSOUT\*\* \(CHROUT\) · KERNAL · \$FFD2/);
    assert.match(md, /\[Open in the X16 Reference\]\(command:x16docs.show\?x\)$/);
});
