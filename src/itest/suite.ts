// The integration tests, run inside VS Code by run.ts. Plain asserts in order; the first failure stops the run.

import * as assert from "assert";
import * as fs from "fs";
import * as vscode from "vscode";
import type { X16DocumentationApi } from "../api";

const extensionId = "yazwh0.bitmagic-x16documentation";

export async function run(): Promise<void> {
    const results: string[] = [];
    const step = async (name: string, body: () => Promise<void>) => {
        const started = Date.now();
        try {
            await body();
            results.push(`  ok   ${name} (${Date.now() - started} ms)`);
        } catch (e) {
            results.push(`  FAIL ${name}`);
            console.log(results.join("\n"));
            throw e;
        }
    };

    const config = () => vscode.workspace.getConfiguration("bitMagicX16Documentation");
    let api!: X16DocumentationApi;

    await step("activates and returns the API", async () => {
        const ext = vscode.extensions.getExtension<X16DocumentationApi>(extensionId);
        assert.ok(ext, "extension not found");
        api = await ext.activate();
        assert.equal(api.version, 1);
    });

    await step("without a copy, the API doesn't download", async () => {
        assert.equal(await api.ready(false), false);
        assert.deepEqual(await api.lookup({ name: "CHROUT" }), []);
    });

    const local = process.env.X16DOCS;
    if (local && fs.existsSync(local)) {
        await step("reads a local copy (bitMagicX16Documentation.localPath)", async () => {
            const changed = once(api.onDidChange);
            await config().update("localPath", local, vscode.ConfigurationTarget.Global);
            await changed;
            assert.equal(await api.ready(false), true);
            const [chrout] = await api.lookup({ name: "CHROUT" });
            assert.equal(chrout?.name, "BSOUT");
        });
        await step("goes back to downloading", async () => {
            const changed = once(api.onDidChange);
            await config().update("localPath", undefined, vscode.ConfigurationTarget.Global);
            await changed;
        });
    }

    await step("downloads the docs (master) when asked", async () => {
        assert.equal(await api.ready(true), true);
        const [chrout] = await api.lookup({ name: "CHROUT", kind: "kernal" });
        assert.equal(chrout?.address, 0xffd2);
    });

    await step("lookup, addressName, search and hover Markdown", async () => {
        assert.equal((await api.lookup({ address: 0x9f23 }))[0]?.name, "DATA0");
        assert.equal((await api.addressName(0xffd2))?.name, "BSOUT");
        const results = await api.search("sprite attributes", 10);
        assert.ok(results.some(r => /sprite attributes/i.test(r.title)), JSON.stringify(results.map(r => r.title)));
        const [poke] = await api.lookup({ name: "POKE", kind: "basic" });
        const md = api.hoverMarkdown(poke);
        assert.match(md, /\*\*POKE\*\*/);
        assert.match(md, /command:x16docs\.show\?/);
        // the link in the Markdown has to work as a command
        const args = JSON.parse(decodeURIComponent(md.match(/command:x16docs\.show\?([^)]+)\)/)![1]));
        assert.equal(args[0].chapter, poke.target.chapter);
    });

    await step("show by name opens the reader at the entry", async () => {
        assert.equal(await api.show({ name: "CHROUT" }, { preserveFocus: true }), true);
        const rendered = await waitForRender(r => r.anchor === "function-name-bsout");
        assert.equal(rendered.anchorFound, true);
        assert.ok(rendered.headings > 50);
        assert.ok(readerTab()?.label.startsWith("X16: KERNAL"), readerTab()?.label);
    });

    await step("images load in the reader", async () => {
        await vscode.commands.executeCommand("x16docs.showNode", { book: "x16", chapter: "chapter-14-hardware-pinouts" });
        const rendered = await waitForRender(r => r.chapter === "chapter-14-hardware-pinouts");
        assert.ok(rendered.images > 0, "no images on the hardware page: " + JSON.stringify(rendered));
        assert.deepEqual(rendered.broken, []);
    });

    await step("look up a word", async () => {
        await vscode.commands.executeCommand("x16docs.lookup", "$9F20");
        const rendered = await waitForRender(r => r.chapter === "chapter-9-vera-programmers-reference");
        assert.equal(rendered.anchorFound, true);
        assert.equal(tabsOfReader(), 1, "a second reader was opened");
    });

    await step("look up asks the language's provider first", async () => {
        assert.ok(api.registerLookupProvider, "registerLookupProvider missing");
        // a provider that knows "SAY" is BASIC's PRINT, and nothing else
        const provider = api.registerLookupProvider("plaintext", (document, position) => {
            const range = document.getWordRangeAtPosition(position);
            return range && document.getText(range) === "SAY" ? { name: "PRINT", kind: "basic" } : undefined;
        });
        try {
            const document = await vscode.workspace.openTextDocument({ language: "plaintext", content: "SAY CHROUT" });
            const editor = await vscode.window.showTextDocument(document);

            editor.selection = new vscode.Selection(0, 1, 0, 1);
            await vscode.commands.executeCommand("x16docs.lookup");
            const said = await waitForRender(r => r.chapter === "chapter-4-basic-programming");
            assert.equal(said.anchor, "print");

            // where the provider has nothing, the usual guess at the word
            assert.equal(vscode.window.activeTextEditor?.document, document, "the editor should still have the focus after a look up");
            editor.selection = new vscode.Selection(0, 6, 0, 6);
            await vscode.commands.executeCommand("x16docs.lookup");
            const guessed = await waitForRender(r => r.anchor === "function-name-bsout");
            assert.equal(guessed.chapter, "chapter-5-kernal");
        } finally {
            provider.dispose();
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        }
    });

    await step("the chat tool answers", async () => {
        if (!vscode.lm?.invokeTool)
            return;
        const result = await vscode.lm.invokeTool("x16docs_search", { input: { query: "memory_fill" }, toolInvocationToken: undefined });
        const text = result.content.map(p => p instanceof vscode.LanguageModelTextPart ? p.value : "").join("");
        assert.match(text, /memory_fill/);
        assert.match(text, /\$FEE4/);
    });

    console.log(results.join("\n"));
}

function once(event: vscode.Event<void>): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timed out waiting for the docs to change")), 60000);
        const d = event(() => {
            clearTimeout(timer);
            d.dispose();
            resolve();
        });
    });
}

interface Rendered { chapter: string; anchor?: string; anchorFound: boolean; headings: number; images: number; broken: string[] }

async function waitForRender(match: (r: Rendered) => boolean, timeout = 15000): Promise<Rendered> {
    const until = Date.now() + timeout;
    let last: Rendered | undefined;
    while (Date.now() < until) {
        const state = await vscode.commands.executeCommand<{ open: boolean; rendered?: Rendered }>("x16docs.readerState");
        last = state?.rendered;
        if (last && match(last))
            return last;
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`the reader didn't show the page; last: ${JSON.stringify(last)}`);
}

function readerTabs(): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap(g => g.tabs)
        .filter(t => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes("x16docs.reader"));
}

function readerTab(): vscode.Tab | undefined {
    return readerTabs()[0];
}

function tabsOfReader(): number {
    return readerTabs().length;
}
