// Against the real X16 docs (see docs.ts for where they come from); skipped without them.

import { test } from "node:test";
import * as assert from "node:assert/strict";
import { haveDocs, loadBook } from "./docs";
import { DocIndex } from "../core/search";

const options = { skip: haveDocs ? false : "no copy of x16-docs (set X16DOCS)" };

test("every chapter is there, contents first", options, () => {
    const book = loadBook();
    assert.equal(book.chapters[0].title, "Contents");
    assert.ok(book.chapters.length >= 25);
    assert.ok(book.chapters.some(c => /KERNAL/.test(c.title)));
});

test("links between chapters all go somewhere", options, () => {
    const book = loadBook();
    const anchors = new Map(book.chapters.map(c => [c.id, new Set(c.headings.map(h => h.anchor))]));
    const broken: string[] = [];
    let count = 0;
    for (const c of book.chapters)
        for (const m of c.html.matchAll(/data-chapter="([^"]+)"(?: data-anchor="([^"]+)")?/g)) {
            count++;
            const target = anchors.get(m[1]);
            if (!target)
                broken.push(`${c.id} -> ${m[1]}`);
        }
    assert.ok(count > 100, `only ${count} links`);
    assert.deepEqual(broken, []);
});

test("most anchors in links match a heading", options, () => {
    const book = loadBook();
    const anchors = new Map(book.chapters.map(c => [c.id, new Set(c.headings.map(h => h.anchor))]));
    let total = 0, missing = 0;
    for (const c of book.chapters)
        for (const m of c.html.matchAll(/data-chapter="([^"]+)" data-anchor="([^"]+)"/g)) {
            total++;
            if (!anchors.get(m[1])?.has(m[2]))
                missing++;
        }
    // the docs have a few links of their own that don't resolve on GitHub either
    assert.ok(missing / total < 0.05, `${missing} of ${total} anchors missing`);
});

test("the extractors find the reference entries", options, () => {
    const book = loadBook();
    const count = (kind: string) => book.entries.filter(e => e.kind === kind).length;
    assert.ok(count("kernal") > 90, `kernal ${count("kernal")}`);
    assert.ok(count("basic") > 130, `basic ${count("basic")}`);
    assert.ok(count("vera") > 60, `vera ${count("vera")}`);
    assert.ok(count("math") > 40, `math ${count("math")}`);
    assert.ok(count("opcode") > 40, `opcode ${count("opcode")}`);
    assert.ok(count("memory") > 50, `memory ${count("memory")}`);
});

test("well known entries", options, () => {
    const index = new DocIndex([loadBook()]);
    const one = (name: string) => index.lookup({ name })[0];

    const chrout = one("CHROUT");
    assert.equal(chrout.name, "BSOUT");
    assert.equal(chrout.address, 0xffd2);
    assert.equal(chrout.target.anchor, "function-name-bsout");

    const fill = one("memory_fill");
    assert.equal(fill.kind, "kernal");
    assert.match(fill.signature ?? "", /memory_fill\(/);
    assert.equal(index.lookup({ name: "memory_fill" }).length, 1);

    const poke = one("POKE");
    assert.equal(poke.kind, "basic");
    assert.match(poke.signature ?? "", /^POKE <address>, <value>/);
    assert.equal(poke.target.anchor, "poke");

    assert.equal(one("BIN$").target.anchor, "bin");
    // "FOR" in r49's keyword table, "FOR-TO-STEP" (with FOR as an alias) later
    assert.match(one("FOR").name, /^FOR/);
    assert.equal(one("FOR").kind, "basic");
    assert.equal(one("ADDR0_L").address, 0x9f20);
    assert.equal(one("VERA_DATA0").name, "DATA0");
    assert.equal(one("LDA").kind, "opcode");
    assert.equal(one("BNE").name, "Bcc");
    assert.equal(one("AYINT").kind, "math");
    assert.equal(one("r1").address, 4);
    assert.ok(!one("sprite_set_image").name.includes("†"));

    const dcVideo = index.lookup({ name: "DC_VIDEO" })[0];
    assert.equal(dcVideo.address, 0x9f29);
    assert.ok(dcVideo.details?.some(([k, v]) => k === "When" && v === "DCSEL=0"));

    assert.equal(index.addressName(0x9f41)?.name, "YM2151 audio controller");
});
