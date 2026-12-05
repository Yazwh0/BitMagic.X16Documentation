// The x16docs_search language model tool, so Copilot Chat and agent mode can look things up in the reference.
// It answers from the docs already downloaded, and only downloads them if there's no copy at all.

import * as vscode from "vscode";
import { entryMarkdown } from "./core/format";
import { DocStore } from "./store";

const maxSectionText = 2500;

export function registerChatTool(store: DocStore): vscode.Disposable | undefined {
    if (!vscode.lm?.registerTool)
        return undefined;
    return vscode.lm.registerTool<{ query: string }>("x16docs_search", {
        prepareInvocation(options) {
            return { invocationMessage: `Searching the X16 Reference for "${options.input.query}"` };
        },
        async invoke(options) {
            const query = String(options.input?.query ?? "").trim();
            return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(await answer(store, query))]);
        },
    });
}

export async function answer(store: DocStore, query: string): Promise<string> {
    if (!query)
        return "Give a name, an address or some words to search for.";
    if (!await store.ensureLoaded(true))
        return `The X16 Reference couldn't be loaded${store.lastError ? `: ${store.lastError}` : ""}.`;

    const out: string[] = [];
    const exact = store.search.lookup({ name: query });
    const results = store.search.search(query, 30);
    const entries = [...exact, ...results.filter(r => r.entry && !exact.includes(r.entry)).map(r => r.entry!)].slice(0, 6);
    if (entries.length) {
        out.push("## Reference entries");
        for (const e of entries)
            out.push("", entryMarkdown(e));
    }

    const sections = results.filter(r => r.type === "section").slice(0, 4);
    if (sections.length) {
        out.push("", "## Sections");
        for (const s of sections) {
            const text = s.section!.text;
            out.push("", `### ${s.detail} › ${s.title}`, "", text.length > maxSectionText ? text.substring(0, maxSectionText) + " …" : text);
        }
    }

    if (!out.length)
        return `Nothing in the X16 Reference matches "${query}".`;
    const source = store.x16Label;
    if (source)
        out.push("", `(From the Commander X16 Programmer's Reference Guide, ${source}.)`);
    return out.join("\n");
}
