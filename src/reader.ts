// The reader: an editor tab showing one chapter at a time, with back and forward, a chapter list, an outline of
// the page, search, and links between chapters that stay in the tab. Everything that opens the docs (the
// contents tree, search, look up, hover links, the API) ends up here.

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { rootToken } from "./core/parse";
import { Book, Chapter, DocTarget } from "./core/types";
import { DocStore } from "./store";

interface HistoryItem {
    target: DocTarget;
    scroll?: number;
}

/** What the page keeps with setState, so the tab comes back where it was after a restart. */
interface PageState {
    target?: DocTarget;
    scroll?: number;
}

export interface ShowOptions {
    /** Leave the focus where it is (eg the editor, after a look up). */
    preserveFocus?: boolean;
    /** Open beside the active editor rather than in it. */
    beside?: boolean;
}

export class Reader implements vscode.Disposable {
    static readonly viewType = "x16docs.reader";

    private panel?: vscode.WebviewPanel;
    private history: HistoryItem[] = [];
    private position = -1;
    private shown?: { book: string; chapter: string };
    /** The page has loaded its script; until then the latest message waits. */
    private ready = false;
    private pending?: unknown;
    /** What the page last said it showed (see reader.js report), for the log and the integration tests. */
    lastRendered?: { chapter: string; anchor?: string; anchorFound: boolean; headings: number; images: number; broken: string[] };
    private readonly disposables: vscode.Disposable[] = [];

    constructor(private readonly store: DocStore, private readonly extensionUri: vscode.Uri, private readonly log: vscode.LogOutputChannel) {
        this.disposables.push(
            vscode.window.registerWebviewPanelSerializer(Reader.viewType, {
                deserializeWebviewPanel: async (panel, state: PageState | undefined) => this.restore(panel, state),
            }),
            store.onDidChange(() => {
                // a new version of the docs: show the same place in it
                if (this.panel && this.current) {
                    this.shown = undefined;
                    this.render(this.current.scroll);
                }
            }));
    }

    get isOpen(): boolean {
        return !!this.panel;
    }

    /** Where the reader is: changes on a move within a page too, which doesn't render it again. */
    get currentTarget(): DocTarget | undefined {
        return this.panel ? this.current?.target : undefined;
    }

    private get current(): HistoryItem | undefined {
        return this.history[this.position];
    }

    /** Opens the reader at a target: a chapter and anchor, or the X16 book's contents if none is given. */
    async show(target?: DocTarget, options: ShowOptions = {}): Promise<boolean> {
        if (!await this.store.ensureLoaded(true))
            return false;
        const resolved = target ?? this.home();
        if (!resolved) {
            vscode.window.showWarningMessage("There are no X16 docs to show yet.");
            return false;
        }

        this.history.splice(this.position + 1);
        this.history.push({ target: resolved });
        this.position = this.history.length - 1;

        this.ensurePanel(options);
        this.render();
        return true;
    }

    private home(): DocTarget | undefined {
        const book = this.store.book("x16") ?? this.store.allBooks[0];
        return book?.chapters.length ? { book: book.id, chapter: book.chapters[0].id } : undefined;
    }

    private ensurePanel(options: ShowOptions) {
        const column = options.beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
        if (this.panel) {
            // beside the code: if the reader is in the same group as the editor, showing it there would cover the
            // code (and take the focus from it), so move it to the side
            const editorColumn = vscode.window.activeTextEditor?.viewColumn;
            const sameGroup = editorColumn !== undefined && editorColumn === this.panel.viewColumn;
            this.panel.reveal(options.beside && sameGroup ? vscode.ViewColumn.Beside : options.beside ? undefined : this.panel.viewColumn, options.preserveFocus);
            return;
        }
        const panel = vscode.window.createWebviewPanel(Reader.viewType, "X16 Reference",
            { viewColumn: column, preserveFocus: options.preserveFocus },
            { enableScripts: true, enableFindWidget: true, retainContextWhenHidden: true, localResourceRoots: this.resourceRoots() });
        this.attach(panel);
    }

    private async restore(panel: vscode.WebviewPanel, state: PageState | undefined) {
        if (this.panel) {
            panel.dispose(); // only one reader
            return;
        }
        panel.webview.options = { enableScripts: true, localResourceRoots: this.resourceRoots() };
        this.attach(panel);
        this.setHtml(panel, this.shell(panel.webview, "Loading the X16 Reference..."));
        if (!await this.store.ensureLoaded(false)) {
            this.setHtml(panel, this.shell(panel.webview, "The X16 Reference isn't downloaded. Open BitMagic X16 in the activity bar to get it."));
            return;
        }
        const target = state?.target && this.store.book(state.target.book) ? state.target : this.home();
        if (!target) {
            this.setHtml(panel, this.shell(panel.webview, "The X16 Reference isn't downloaded. Open BitMagic X16 in the activity bar to get it."));
            return;
        }
        this.history = [{ target, scroll: state?.scroll }];
        this.position = 0;
        this.render(state?.scroll);
    }

    private attach(panel: vscode.WebviewPanel) {
        this.panel = panel;
        this.shown = undefined;
        panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
        panel.onDidDispose(() => {
            this.panel = undefined;
            this.shown = undefined;
            this.history = [];
            this.position = -1;
        }, null, this.disposables);
        panel.webview.onDidReceiveMessage(m => this.onMessage(m), null, this.disposables);
    }

    private setHtml(panel: vscode.WebviewPanel, html: string) {
        this.ready = false;
        this.pending = undefined;
        panel.webview.html = html;
    }

    private post(message: unknown) {
        if (this.ready)
            this.panel?.webview.postMessage(message);
        else
            this.pending = message;
    }

    private async onMessage(m: any) {
        switch (m?.type) {
            case "ready":
                this.ready = true;
                if (this.pending) {
                    this.panel?.webview.postMessage(this.pending);
                    this.pending = undefined;
                }
                break;
            case "navigate": {
                const book = m.book ?? this.current?.target.book;
                if (book && m.chapter)
                    await this.show({ book, chapter: m.chapter, anchor: m.anchor || undefined }, { preserveFocus: true });
                break;
            }
            case "external":
                if (typeof m.href === "string" && /^(https?|mailto):/i.test(m.href))
                    vscode.env.openExternal(vscode.Uri.parse(m.href));
                break;
            case "file":
                this.openFile(m.path);
                break;
            case "back":
                this.go(-1);
                break;
            case "forward":
                this.go(1);
                break;
            case "home": {
                const home = this.homeOf(this.current?.target.book);
                if (home)
                    await this.show(home, { preserveFocus: true });
                break;
            }
            case "rendered":
                this.lastRendered = m;
                if (m.broken?.length)
                    this.log.warn(`${m.chapter}: ${m.broken.length} image(s) didn't load: ${m.broken.slice(0, 3).join(", ")}`);
                if (!m.anchorFound)
                    this.log.info(`${m.chapter}: no #${m.anchor} on the page`);
                break;
            case "scroll":
                if (this.current && typeof m.top === "number")
                    this.current.scroll = m.top;
                break;
            case "search": {
                const results = this.store.search.search(String(m.text ?? ""), 25).map(r => ({
                    title: r.title, detail: r.detail, description: r.description, target: r.target, entry: r.type === "entry",
                }));
                this.post({ type: "results", text: m.text, results });
                break;
            }
            case "open":
                if (m.target?.book && m.target?.chapter)
                    await this.show(m.target, { preserveFocus: true });
                break;
        }
    }

    private homeOf(bookId: string | undefined): DocTarget | undefined {
        const book = (bookId && this.store.book(bookId)) || undefined;
        return book?.chapters.length ? { book: book.id, chapter: book.chapters[0].id } : this.home();
    }

    private go(step: number) {
        const next = this.position + step;
        if (next < 0 || next >= this.history.length)
            return;
        this.position = next;
        this.render(this.current?.scroll);
    }

    private openFile(rel: unknown) {
        const book = this.current && this.store.book(this.current.target.book);
        if (!book || typeof rel !== "string")
            return;
        const file = path.join(book.root, ...rel.split("/"));
        if (fs.existsSync(file) && path.resolve(file).startsWith(path.resolve(book.root)))
            vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file));
        else if (book.sourceUrl)
            vscode.env.openExternal(vscode.Uri.parse(`${book.sourceUrl}/${rel.split("/").map(encodeURIComponent).join("/")}`));
    }

    private render(scroll?: number) {
        const panel = this.panel;
        const item = this.current;
        if (!panel || !item)
            return;

        const book = this.store.book(item.target.book);
        const chapter = book?.chapters.find(c => c.id === item.target.chapter);
        if (!book || !chapter) {
            panel.title = "X16 Reference";
            this.setHtml(panel, this.shell(panel.webview, "That page isn't in the docs any more."));
            this.shown = undefined;
            return;
        }

        panel.title = shortTitle(chapter.title, book);
        const nav = { canBack: this.position > 0, canForward: this.position < this.history.length - 1 };

        // the same chapter is already on the page: just move within it
        if (this.ready && this.shown && this.shown.book === book.id && this.shown.chapter === chapter.id) {
            panel.webview.postMessage({ type: "scrollTo", anchor: item.target.anchor, scroll, target: item.target, ...nav });
            return;
        }

        if (!this.shown) {
            panel.webview.options = { enableScripts: true, localResourceRoots: this.resourceRoots() };
            this.setHtml(panel, this.shell(panel.webview));
        }
        this.shown = { book: book.id, chapter: chapter.id };

        const root = panel.webview.asWebviewUri(vscode.Uri.file(book.root)).toString();
        const index = book.chapters.indexOf(chapter);
        this.post({
            type: "page",
            target: item.target,
            scroll,
            ...nav,
            html: chapter.html.split(rootToken).join(root),
            title: chapter.title,
            book: { id: book.id, title: book.title, source: book.source, sourceUrl: book.sourceUrl },
            outline: chapter.headings.filter(h => h.level >= 2 && h.level <= 3).map(h => ({ level: h.level, text: h.text, anchor: h.anchor })),
            chapters: this.store.allBooks.map(b => ({ id: b.id, title: b.title, chapters: b.chapters.map(c => ({ id: c.id, title: c.title })) })),
            previous: chapterLink(book.chapters[index - 1]),
            next: chapterLink(book.chapters[index + 1]),
        });
    }

    private resourceRoots(): vscode.Uri[] {
        return [vscode.Uri.joinPath(this.extensionUri, "media"), ...this.store.allBooks.map(b => vscode.Uri.file(b.root))];
    }

    /** The page's frame; the chapters come in by message, so moving around doesn't reload it. */
    private shell(webview: vscode.Webview, notice?: string): string {
        const nonce = makeNonce();
        const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", f));
        const csp = [
            "default-src 'none'",
            `img-src ${webview.cspSource} https: data:`,
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `script-src 'nonce-${nonce}'`,
            `font-src ${webview.cspSource}`,
        ].join("; ");
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media("reader.css")}">
<title>X16 Reference</title>
</head>
<body>
<header class="toolbar">
  <button id="back" title="Back (Alt+Left)" disabled>&#8592;</button>
  <button id="forward" title="Forward (Alt+Right)" disabled>&#8594;</button>
  <button id="home" title="Contents">Contents</button>
  <select id="chapters" title="Go to a chapter"></select>
  <button id="outlineToggle" title="Show or hide the outline of this page">Outline</button>
  <div class="search">
    <input id="search" type="search" placeholder="Search the reference" spellcheck="false" autocomplete="off">
    <ul id="results" hidden></ul>
  </div>
</header>
<div class="layout">
  <nav id="outline" aria-label="On this page"></nav>
  <main id="scroller">
    <article id="content">${notice ? `<p class="notice">${escapeHtml(notice)}</p>` : ""}</article>
    <footer id="footer"></footer>
  </main>
</div>
<script nonce="${nonce}" src="${media("reader.js")}"></script>
</body>
</html>`;
    }

    dispose() {
        this.panel?.dispose();
        this.disposables.forEach(d => d.dispose());
    }
}

function chapterLink(c: Chapter | undefined) {
    return c ? { id: c.id, title: c.title } : undefined;
}

/** "Chapter 5: KERNAL" → "X16: KERNAL"; a contributed book's chapters get its title instead. */
function shortTitle(title: string, book: Book): string {
    const short = title.replace(/^(Chapter \d+|Appendix [A-Z]):\s*/i, "");
    return book.id === "x16" ? `X16: ${short}` : `${book.title}: ${short}`;
}

function makeNonce(): string {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let s = "";
    for (let i = 0; i < 32; i++)
        s += chars[Math.floor(Math.random() * chars.length)];
    return s;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
