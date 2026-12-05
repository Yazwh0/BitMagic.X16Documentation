// Search (a quick pick that searches as you type) and Look Up (the word under the cursor or the selection).

import * as vscode from "vscode";
import { pickEntry, showTarget } from "./api";
import { hasLookupProvider, lookupAt } from "./lookupProviders";
import { formatAddress, SearchResult } from "./core/search";
import { Reader } from "./reader";
import { DocStore } from "./store";

type Item = vscode.QuickPickItem & { result?: SearchResult };

export async function searchCommand(store: DocStore, reader: Reader, initial?: string) {
    if (!await store.ensureLoaded(true))
        return;

    const pick = vscode.window.createQuickPick<Item>();
    pick.placeholder = "Search the X16 Reference: a routine, register, address ($FFD2), BASIC keyword, instruction or topic";
    pick.matchOnDescription = false;
    pick.matchOnDetail = false;

    const update = () => {
        const results = store.search.search(pick.value, 60);
        const entries = results.filter(r => r.type === "entry");
        const sections = results.filter(r => r.type === "section");
        const items: Item[] = [];
        if (entries.length) {
            items.push({ label: "Reference", kind: vscode.QuickPickItemKind.Separator });
            items.push(...entries.slice(0, 25).map(toItem));
        }
        if (sections.length) {
            items.push({ label: "Pages", kind: vscode.QuickPickItemKind.Separator });
            items.push(...sections.slice(0, 35).map(toItem));
        }
        pick.items = items;
    };

    pick.onDidChangeValue(update);
    pick.onDidAccept(() => {
        const chosen = pick.selectedItems[0]?.result;
        pick.hide();
        if (chosen)
            reader.show(chosen.target);
    });
    pick.onDidHide(() => pick.dispose());

    if (initial) {
        pick.value = initial;
        update();
    }
    pick.show();
}

function toItem(r: SearchResult): Item {
    return {
        label: r.type === "entry" ? `$(symbol-${icon(r)}) ${r.title}` : `$(file-text) ${r.title}`,
        description: r.detail,
        detail: r.description,
        alwaysShow: true, // the results are already filtered; don't let the quick pick filter them again
        result: r,
    };
}

function icon(r: SearchResult): string {
    switch (r.entry?.kind) {
        case "kernal":
        case "math":
            return "method";
        case "basic":
            return "keyword";
        case "vera":
        case "io":
        case "memory":
            return "variable";
        case "opcode":
            return "operator";
        default:
            return "misc";
    }
}

/**
 * The word under the cursor ($FFD2, CHROUT, CHR$, PRINT#) or the selection, looked up; a search if it isn't found.
 * Where the language's extension has a lookup provider, it says what's under the cursor instead.
 */
export async function lookupCommand(store: DocStore, reader: Reader, word?: string) {
    if (word === undefined) {
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.selection.isEmpty && hasLookupProvider(editor.document.languageId)) {
            const target = await lookupAt(editor.document, editor.selection.active);
            if (target) {
                await showTarget(store, reader, target, { beside: true, preserveFocus: true });
                return;
            }
        }
    }

    const text = word ?? wordAtCursor();
    if (!text) {
        await searchCommand(store, reader);
        return;
    }
    if (!await store.ensureLoaded(true))
        return;

    const found = store.search.lookup({ name: text });
    if (found.length === 0) {
        await searchCommand(store, reader, text);
        return;
    }
    const isAddress = /^(\$|0x)/i.test(text);
    const entry = found.length === 1 || isAddress ? found[0] : await pickEntry(found);
    if (entry)
        await reader.show(entry.target, { beside: true, preserveFocus: true });
    if (isAddress && found.length > 1)
        vscode.window.setStatusBarMessage(`${text}: ${found.slice(0, 3).map(e => `${e.name} (${formatAddress(e.address!, e.addressEnd)})`).join(", ")}`, 6000);
}

function wordAtCursor(): string | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor)
        return undefined;
    const selection = editor.selection;
    if (!selection.isEmpty) {
        const text = editor.document.getText(selection).trim();
        return text.length && text.length < 80 && !text.includes("\n") ? text : undefined;
    }
    const range = editor.document.getWordRangeAtPosition(selection.active, /(\$|0x)?[A-Za-z0-9_.]+[$#%]?/);
    return range ? editor.document.getText(range).replace(/^\.+|\.+$/g, "") : undefined;
}
