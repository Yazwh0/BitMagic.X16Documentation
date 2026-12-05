import * as vscode from "vscode";
import { createApi, showTarget, ShowTarget, X16DocumentationApi } from "./api";
import { registerChatTool } from "./chatTool";
import { lookupCommand, searchCommand } from "./commands";
import { DocTarget } from "./core/types";
import { Reader } from "./reader";
import { DocStore } from "./store";
import { ContentsTree } from "./tree";

export function activate(context: vscode.ExtensionContext): X16DocumentationApi {
    const log = vscode.window.createOutputChannel("X16 Reference", { log: true });
    const store = new DocStore(context, log);
    const reader = new Reader(store, context.extensionUri, log);
    const tree = new ContentsTree(store);

    // the languages with Look Up on the context menu: the user's, and those other extensions declare
    const setLanguages = () => vscode.commands.executeCommand("setContext", "x16docs.languages", lookupLanguages());
    setLanguages();

    context.subscriptions.push(
        log, store, reader,
        vscode.window.createTreeView("x16docs.contents", { treeDataProvider: tree, showCollapseAll: true }),
        vscode.commands.registerCommand("x16docs.open", () => reader.show()),
        vscode.commands.registerCommand("x16docs.search", (text?: string) => searchCommand(store, reader, typeof text === "string" ? text : undefined)),
        vscode.commands.registerCommand("x16docs.lookup", (word?: string) => lookupCommand(store, reader, typeof word === "string" ? word : undefined)),
        vscode.commands.registerCommand("x16docs.update", () => store.update()),
        vscode.commands.registerCommand("x16docs.chooseVersion", () => chooseVersion()),
        vscode.commands.registerCommand("x16docs.show", (target?: ShowTarget, options?: { preserveFocus?: boolean; beside?: boolean }) =>
            showTarget(store, reader, target, options ?? { beside: true, preserveFocus: true })),
        // for the integration tests: what the reader last showed
        vscode.commands.registerCommand("x16docs.readerState", () => ({ open: reader.isOpen, target: reader.currentTarget, rendered: reader.lastRendered })),
        vscode.commands.registerCommand("x16docs.showNode", (target: DocTarget) => reader.show(target, { preserveFocus: true })),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration("bitMagicX16Documentation.languages"))
                setLanguages();
        }),
        vscode.extensions.onDidChange(() => setLanguages()),
    );

    const tool = registerChatTool(store);
    if (tool)
        context.subscriptions.push(tool);

    // the contents view shows what's downloaded straight away; nothing is fetched until it's asked for
    store.ensureLoaded(false);

    return createApi(store, reader);
}

/** The user's languages setting, plus contributes["bitMagicX16Documentation.languages"] from every extension. */
export function lookupLanguages(): string[] {
    const languages = new Set(vscode.workspace.getConfiguration("bitMagicX16Documentation").get<string[]>("languages", []));
    for (const ext of vscode.extensions.all) {
        const declared = ext.packageJSON?.contributes?.["bitMagicX16Documentation.languages"];
        for (const id of Array.isArray(declared) ? declared : [])
            if (typeof id === "string" && id)
                languages.add(id);
    }
    return [...languages];
}

async function chooseVersion() {
    const { listReleases } = await import("./download");
    const config = vscode.workspace.getConfiguration("bitMagicX16Documentation");
    const setting = config.get<string>("version", "master");
    const current = setting === "tag" ? config.get<string>("versionTag", "") : setting;
    let releases: { tag: string; date: string }[] = [];
    try {
        releases = await listReleases();
    } catch (e) {
        vscode.window.showWarningMessage(`Couldn't get the list of releases: ${e instanceof Error ? e.message : e}`);
    }
    const items: (vscode.QuickPickItem & { value: string })[] = [
        { label: "master", description: "The newest changes, which may describe a ROM that isn't out yet", value: "master" },
        { label: "latest", description: "The newest release, which matches the newest ROM", value: "latest" },
        ...releases.map(r => ({ label: r.tag, description: r.date ? `Released ${r.date}` : "", value: r.tag })),
    ];
    for (const item of items)
        if (item.value === current)
            item.description = `${item.description} (current)`.trim();
    const pick = await vscode.window.showQuickPick(items, { placeHolder: "Which version of the X16 docs?" });
    if (!pick || pick.value === current)
        return;
    if (pick.value === "master" || pick.value === "latest") {
        await config.update("version", pick.value, vscode.ConfigurationTarget.Global);
    } else {
        await config.update("versionTag", pick.value, vscode.ConfigurationTarget.Global);
        await config.update("version", "tag", vscode.ConfigurationTarget.Global);
    }
}

export function deactivate() { }
