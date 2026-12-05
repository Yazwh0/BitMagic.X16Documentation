// Loads the X16 docs for the tests: from X16DOCS if set, else the clone next to the repo's files
// (upstream-x16-docs, which git ignores). The tests that need them are skipped if neither is there.

import * as fs from "fs";
import * as path from "path";
import { SourceFile } from "../core/parse";
import { parseX16Book } from "../core/x16";
import { Book } from "../core/types";

export const docsFolder = process.env.X16DOCS ?? path.join(__dirname, "..", "..", "upstream-x16-docs");
export const haveDocs = fs.existsSync(path.join(docsFolder, "Commander X16 Programmer's Reference Guide.md"));

let cached: Book | undefined;

export function loadBook(): Book {
    if (cached)
        return cached;
    const files: SourceFile[] = fs.readdirSync(docsFolder)
        .filter(f => f.toLowerCase().endsWith(".md"))
        .map(f => ({ file: f, text: fs.readFileSync(path.join(docsFolder, f), "utf8") }));
    cached = parseX16Book({ root: docsFolder, files });
    return cached;
}
