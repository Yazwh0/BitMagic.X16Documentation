// The API other extensions get from this one:
//
//     const ext = vscode.extensions.getExtension<X16DocumentationApi>("yazwh0.bitmagic-x16documentation");
//     const docs = ext && await ext.activate();
//
// It's optional for them: if this extension isn't installed, getExtension returns undefined and they carry on
// without docs. The README has the types to copy into a caller.

import * as vscode from "vscode";
import { entryMarkdown } from "./core/format";
import { describeEntry, DocIndex, LookupQuery, SearchResult } from "./core/search";
import { DocEntry, DocTarget, EntryKind } from "./core/types";
import { LookupProvider, registerLookupProvider } from "./lookupProviders";
import { Reader } from "./reader";
import { DocStore } from "./store";

export type { DocEntry, DocTarget, EntryKind, LookupProvider, LookupQuery };

/** A target for show: a place in the docs, or something to look up there. */
export type ShowTarget = DocTarget | { name: string; kind?: EntryKind | EntryKind[] } | { address: number } | { query: string };

export interface X16DocumentationApi {
    /** Goes up when the API changes in a way callers may need to check for. */
    readonly version: 1;

    /** Fires when the docs are loaded, updated, or a doc set is added or removed. */
    readonly onDidChange: vscode.Event<void>;

    /**
     * Loads the docs. Without download (the default), only a copy that's already downloaded is used, so this
     * never starts a download behind the user's back; it's quick once loaded. Returns whether there are docs.
     */
    ready(download?: boolean): Promise<boolean>;

    /** Entries exactly matching a name (or alias) or an address. Pass the kind when you know what the word is. */
    lookup(query: LookupQuery): Promise<DocEntry[]>;

    /** The best name for an address: a routine or register at it, or the smallest memory range holding it. */
    addressName(address: number): Promise<DocEntry | undefined>;

    /** Free text search over the entries and every section of the docs. */
    search(text: string, limit?: number): Promise<{ title: string; detail: string; description?: string; target: DocTarget; entry?: DocEntry }[]>;

    /**
     * Hover-ready Markdown for an entry, ending with a link that opens it in the reader. The link is a command
     * link, so the MarkdownString it goes in needs isTrusted: { enabledCommands: ["x16docs.show"] }.
     */
    hoverMarkdown(entry: DocEntry, options?: { brief?: boolean }): string;

    /** A command: link that opens a target in the reader, for your own Markdown. */
    showLink(target: ShowTarget): string;

    /** Opens the reader at a target. Downloads the docs first if need be. */
    show(target: ShowTarget, options?: { preserveFocus?: boolean; beside?: boolean }): Promise<boolean>;

    /**
     * Tells Look Up (Ctrl+F1) what's at a position in your language, eg `{ name: "LOAD", kind: "basic" }`, rather
     * than it guessing from the text. Return undefined where there's nothing, and the usual guess is used. Added
     * after version 1 shipped, so check it's there before calling it.
     */
    registerLookupProvider?(languageId: string, provider: LookupProvider): vscode.Disposable;
}

export function showLink(target: ShowTarget): string {
    return `command:x16docs.show?${encodeURIComponent(JSON.stringify([target]))}`;
}

export function createApi(store: DocStore, reader: Reader): X16DocumentationApi {
    const index = async (): Promise<DocIndex> => {
        await store.ensureLoaded(false);
        return store.search;
    };

    return {
        version: 1,
        onDidChange: store.onDidChange,
        ready: download => store.ensureLoaded(!!download),
        lookup: async query => (await index()).lookup(query),
        addressName: async address => (await index()).addressName(address),
        search: async (text, limit) => (await index()).search(text, limit).map(simplify),
        hoverMarkdown: (entry, options) => entryMarkdown(entry, { link: showLink(entry.target), brief: options?.brief }),
        showLink,
        show: (target, options) => showTarget(store, reader, target, options),
        registerLookupProvider,
    };
}

function simplify(r: SearchResult) {
    return { title: r.title, detail: r.detail, description: r.description, target: r.target, entry: r.entry };
}

/** Opens a target: a place, or the entry a name or address finds, or a search when there's more than one or none. */
export async function showTarget(store: DocStore, reader: Reader, target: ShowTarget | undefined,
    options?: { preserveFocus?: boolean; beside?: boolean }): Promise<boolean> {
    if (!target)
        return reader.show(undefined, options);
    if ("chapter" in target && "book" in target)
        return reader.show(target, options);

    if (!await store.ensureLoaded(true))
        return false;
    if ("query" in target) {
        await vscode.commands.executeCommand("x16docs.search", target.query);
        return true;
    }
    const found = "address" in target ? store.search.lookup({ address: target.address }) : store.search.lookup(target);
    if (found.length === 1 || found.length > 1 && "address" in target)
        return reader.show(found[0].target, options);
    if (found.length > 1) {
        const pick = await pickEntry(found);
        return pick ? reader.show(pick.target, options) : false;
    }
    await vscode.commands.executeCommand("x16docs.search", "address" in target ? `$${target.address.toString(16).toUpperCase()}` : target.name);
    return true;
}

export async function pickEntry(entries: DocEntry[]): Promise<DocEntry | undefined> {
    const pick = await vscode.window.showQuickPick(entries.map(e => ({
        label: e.name, description: describeEntry(e), detail: e.summary, entry: e,
    })), { placeHolder: "More than one entry has that name", matchOnDescription: true });
    return pick?.entry;
}
