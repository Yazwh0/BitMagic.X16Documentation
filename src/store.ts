// Holds the books: the X16 docs (downloaded, or from a local folder) and the doc sets other extensions add.
// Loads them on first use, rebuilds the search when anything changes, and checks for a newer release once a day.

import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import { download, installedVersions, Installed, resolveVersion, docsRepo } from "./download";
import { parseBook, SourceFile } from "./core/parse";
import { DocIndex } from "./core/search";
import { Book, DocEntry, EntryKind } from "./core/types";
import { parseX16Book } from "./core/x16";

const lastCheckKey = "x16docs.lastUpdateCheck";
const dayMs = 24 * 60 * 60 * 1000;

/** What another extension puts in its package.json, under contributes["bitMagicX16Documentation.docs"]. */
interface ContributedDocs {
    /** The folder of Markdown files, relative to the extension. */
    path: string;
    title: string;
    /** Defaults to the extension's id. */
    id?: string;
    /** A JSON file of reference entries, relative to the extension (see README). */
    entries?: string;
    /** The contents page in the folder, if it isn't index.md or README.md. */
    index?: string;
}

interface ContributedEntry {
    name: string;
    kind?: EntryKind;
    aliases?: string[];
    address?: number | string;
    addressEnd?: number | string;
    summary: string;
    signature?: string;
    details?: [string, string][];
    /** The Markdown file it's in, relative to the docs folder. */
    file: string;
    anchor?: string;
}

export class DocStore implements vscode.Disposable {
    private books: Book[] = [];
    private x16?: Installed & { local?: boolean };
    private index = new DocIndex([]);
    private loading?: Promise<void>;
    private loaded = false;
    private failure?: string;
    private readonly changed = new vscode.EventEmitter<void>();
    private readonly disposables: vscode.Disposable[] = [this.changed];

    readonly onDidChange = this.changed.event;

    constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
        this.disposables.push(
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration("bitMagicX16Documentation.version") || e.affectsConfiguration("bitMagicX16Documentation.versionTag") || e.affectsConfiguration("bitMagicX16Documentation.localPath"))
                    this.reload(true);
            }),
            vscode.extensions.onDidChange(() => {
                if (this.loaded)
                    this.reload(false);
            }));
        this.setContext();
    }

    get isLoaded(): boolean {
        return this.loaded;
    }

    get lastError(): string | undefined {
        return this.failure;
    }

    get allBooks(): readonly Book[] {
        return this.books;
    }

    get search(): DocIndex {
        return this.index;
    }

    /** "x16-docs r49", for showing where the docs came from. */
    get x16Label(): string | undefined {
        return this.x16 ? (this.x16.local ? `x16-docs (${this.x16.folder})` : `x16-docs ${this.x16.label}`) : undefined;
    }

    book(id: string): Book | undefined {
        return this.books.find(b => b.id === id);
    }

    /**
     * Loads the docs if they aren't yet. With download, gets them from GitHub if there's no copy (showing
     * progress); without, only what's already here is loaded, so an API call from a hover never starts a download.
     * Returns whether there are any docs.
     */
    async ensureLoaded(download: boolean): Promise<boolean> {
        if (this.loaded && (this.x16 || !download))
            return this.hasDocs;
        // one that's under way may not be allowed to download, so wait for it and look again
        while (this.loading)
            await this.loading;
        if (this.loaded && (this.x16 || !download))
            return this.hasDocs;
        this.loading = this.load(download).finally(() => this.loading = undefined);
        await this.loading;
        if (download && !this.x16 && this.failure)
            this.showFailure();
        return this.hasDocs;
    }

    private get hasDocs(): boolean {
        return this.loaded && this.books.length > 0;
    }

    /** Downloads the version the settings ask for, even if there's a copy. */
    async update(): Promise<void> {
        const local = this.localPath();
        if (local) {
            await this.reload(true);
            vscode.window.showInformationMessage(`The X16 Reference is read from ${local} (bitMagicX16Documentation.localPath), so there's nothing to download.`);
            return;
        }
        try {
            const version = this.version();
            const { ref, label } = await resolveVersion(version);
            if (this.x16 && this.x16.ref === ref) {
                vscode.window.showInformationMessage(`The X16 Reference is up to date (${label}).`);
                return;
            }
            await this.downloadWithProgress(version, ref, label);
            await this.reload(false);
            vscode.window.showInformationMessage(`The X16 Reference is now ${label}.`);
        } catch (e) {
            this.failure = message(e);
            this.showFailure();
        }
    }

    async reload(download: boolean): Promise<void> {
        this.loaded = false;
        this.x16 = undefined;
        await this.ensureLoaded(download);
    }

    private async load(allowDownload: boolean): Promise<void> {
        this.setContext(true);
        this.failure = undefined;
        try {
            const books: Book[] = [];
            const x16 = await this.findX16(allowDownload);
            if (x16) {
                try {
                    books.push(await this.readX16(x16));
                    this.x16 = x16;
                } catch (e) {
                    this.failure = `Couldn't read the X16 docs in ${x16.folder}: ${message(e)}`;
                    this.log.error(this.failure);
                }
            }
            books.push(...await this.readContributed());
            this.books = books;
            this.index = new DocIndex(books);
            this.loaded = true;
            this.log.info(`Loaded ${books.length} book(s): ${books.map(b => `${b.title} (${b.chapters.length} chapters, ${b.entries.length} entries)`).join(", ")}`);
        } catch (e) {
            this.failure = message(e);
            this.log.error(`Loading the docs: ${this.failure}`);
        } finally {
            this.setContext(false);
            this.changed.fire();
        }
        if (this.x16 && !this.x16.local)
            this.checkForUpdate();
    }

    private async findX16(allowDownload: boolean): Promise<(Installed & { local?: boolean }) | undefined> {
        const local = this.localPath();
        if (local)
            return { ref: "local", label: "local", version: "local", downloaded: "", folder: local, local: true };

        const version = this.version();
        const installed = await installedVersions(this.storage());
        const match = installed.find(i => i.version === version || i.ref === version) ?? (version === "latest" ? installed[0] : undefined);
        if (match)
            return match;
        if (!allowDownload)
            return undefined;

        try {
            const { ref, label } = await resolveVersion(version);
            return await this.downloadWithProgress(version, ref, label);
        } catch (e) {
            this.failure = `Couldn't download the X16 docs: ${message(e)}`;
            this.log.error(this.failure);
            // an older copy is better than nothing
            return installed[0];
        }
    }

    private async downloadWithProgress(version: string, ref: string, label: string): Promise<Installed> {
        this.log.info(`Downloading ${docsRepo} ${label}`);
        return await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Downloading the X16 Reference (${label})`,
            cancellable: true,
        }, async (progress, token) => {
            const abort = new AbortController();
            token.onCancellationRequested(() => abort.abort());
            let last = 0;
            return await download(this.storage(), version, ref, label, (done, total) => {
                const percent = total ? Math.floor(done * 100 / total) : 0;
                progress.report({ increment: percent - last, message: `${done} of ${total} files` });
                last = percent;
            }, abort.signal);
        });
    }

    /** Once a day at most: if the latest release (or master) has moved on, download it and reload. */
    private async checkForUpdate() {
        const config = vscode.workspace.getConfiguration("bitMagicX16Documentation");
        if (!config.get<boolean>("checkForUpdates", true) || !this.x16)
            return;
        const version = this.version();
        if (version !== "latest" && version !== "master" && version !== "main")
            return;
        const last = this.context.globalState.get<number>(lastCheckKey, 0);
        if (Date.now() - last < dayMs)
            return;
        await this.context.globalState.update(lastCheckKey, Date.now());
        try {
            const { ref, label } = await resolveVersion(version);
            if (ref === this.x16.ref)
                return;
            this.log.info(`Updating the X16 docs from ${this.x16.label} to ${label}`);
            await download(this.storage(), version, ref, label);
            await this.reload(false);
            vscode.window.showInformationMessage(`The X16 Reference has been updated to ${label}.`);
        } catch (e) {
            this.log.warn(`Checking for updated X16 docs: ${message(e)}`);
        }
    }

    private async readX16(installed: Installed & { local?: boolean }): Promise<Book> {
        const names = await fs.readdir(installed.folder);
        const files: SourceFile[] = [];
        for (const name of names.filter(n => n.toLowerCase().endsWith(".md")))
            files.push({ file: name, text: await fs.readFile(path.join(installed.folder, name), "utf8") });
        if (!files.length)
            throw new Error("there are no Markdown files there");
        return parseX16Book({
            root: installed.folder,
            files,
            source: installed.local ? "x16-docs (local)" : `x16-docs ${installed.label}`,
            sourceUrl: installed.local ? undefined : `https://github.com/${docsRepo}/tree/${installed.ref}`,
        });
    }

    /** The doc sets other extensions declare in contributes["bitMagicX16Documentation.docs"]. */
    private async readContributed(): Promise<Book[]> {
        const books: Book[] = [];
        for (const ext of vscode.extensions.all) {
            const declared = ext.packageJSON?.contributes?.["bitMagicX16Documentation.docs"];
            if (!declared)
                continue;
            const sets: ContributedDocs[] = Array.isArray(declared) ? declared : [declared];
            for (const [n, set] of sets.entries()) {
                try {
                    if (!set?.path || !set.title)
                        throw new Error("each doc set needs a path and a title");
                    books.push(await this.readContributedSet(ext, set, n));
                } catch (e) {
                    this.log.warn(`Docs from ${ext.id}: ${message(e)}`);
                }
            }
        }
        return books;
    }

    private async readContributedSet(ext: vscode.Extension<unknown>, set: ContributedDocs, n: number): Promise<Book> {
        const root = path.join(ext.extensionPath, set.path);
        const files: SourceFile[] = [];
        for (const file of await markdownFiles(root))
            files.push({ file, text: await fs.readFile(path.join(root, ...file.split("/")), "utf8") });
        if (!files.length)
            throw new Error(`${set.path} has no Markdown files`);

        const id = set.id ?? (n ? `${ext.id}.${n}` : ext.id);
        const { book } = parseBook({ id, title: set.title, root, files, indexFile: set.index, source: ext.packageJSON?.displayName ?? ext.id });

        if (set.entries) {
            const raw = JSON.parse(await fs.readFile(path.join(ext.extensionPath, set.entries), "utf8")) as ContributedEntry[];
            book.entries = raw.flatMap(e => {
                const chapter = book.chapters.find(c => c.file.toLowerCase() === e.file?.replace(/\\/g, "/").toLowerCase());
                if (!e.name || !chapter)
                    return [];
                const entry: DocEntry = {
                    kind: e.kind ?? "other",
                    name: e.name,
                    aliases: e.aliases,
                    address: number(e.address),
                    addressEnd: number(e.addressEnd),
                    summary: e.summary ?? "",
                    signature: e.signature,
                    details: e.details,
                    target: { book: id, chapter: chapter.id, anchor: e.anchor },
                };
                return [entry];
            });
        }
        return book;
    }

    /** What to download: master, latest, or a release tag. */
    private version(): string {
        const config = vscode.workspace.getConfiguration("bitMagicX16Documentation");
        const version = config.get<string>("version", "master").trim() || "master";
        if (version === "tag")
            return config.get<string>("versionTag", "").trim() || "latest";
        return version; // master, latest, or a tag typed straight into version by an older setup
    }

    private localPath(): string | undefined {
        const p = vscode.workspace.getConfiguration("bitMagicX16Documentation").get<string>("localPath", "").trim();
        return p ? p.replace(/^~(?=[\\/])/, process.env.USERPROFILE ?? process.env.HOME ?? "~") : undefined;
    }

    private storage(): string {
        return path.join(this.context.globalStorageUri.fsPath, "x16-docs");
    }

    private setContext(loading?: boolean) {
        vscode.commands.executeCommand("setContext", "x16docs.loaded", this.loaded && !!this.x16);
        if (loading !== undefined)
            vscode.commands.executeCommand("setContext", "x16docs.loading", loading);
    }

    private showFailure() {
        const text = this.failure ?? "Couldn't load the X16 Reference.";
        vscode.window.showErrorMessage(text, "Try Again", "Settings").then(choice => {
            if (choice === "Try Again")
                this.reload(true);
            else if (choice === "Settings")
                vscode.commands.executeCommand("workbench.action.openSettings", "bitMagicX16Documentation");
        });
    }

    dispose() {
        this.disposables.forEach(d => d.dispose());
    }
}

async function markdownFiles(root: string, rel = ""): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
        const file = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory())
            found.push(...await markdownFiles(root, file));
        else if (entry.name.toLowerCase().endsWith(".md"))
            found.push(file);
    }
    return found;
}

function number(v: number | string | undefined): number | undefined {
    if (typeof v === "number")
        return v;
    if (typeof v === "string") {
        const m = /^(?:\$|0x)?([0-9a-f]+)$/i.exec(v.trim());
        return m ? parseInt(m[1], 16) : undefined;
    }
    return undefined;
}

function message(e: unknown): string {
    if (e instanceof Error && e.name === "AbortError")
        return "the download was cancelled";
    return e instanceof Error ? e.message : String(e);
}
