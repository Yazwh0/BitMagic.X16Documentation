// The Contents view: the books (when there's more than one), their chapters, and each chapter's headings two
// levels down. Clicking opens the reader there.

import * as vscode from "vscode";
import { Book, Chapter, DocTarget, Heading } from "./core/types";
import { DocStore } from "./store";

type Node =
    | { type: "book"; book: Book }
    | { type: "chapter"; book: Book; chapter: Chapter }
    | { type: "heading"; book: Book; chapter: Chapter; heading: Heading; children: Heading[] };

export class ContentsTree implements vscode.TreeDataProvider<Node> {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;

    constructor(private readonly store: DocStore) {
        store.onDidChange(() => this.changed.fire());
    }

    getChildren(node?: Node): Node[] {
        if (!node) {
            if (!this.store.isLoaded)
                return [];
            const books = this.store.allBooks;
            return books.length === 1 ? this.chapters(books[0]) : books.map(book => ({ type: "book", book }));
        }
        switch (node.type) {
            case "book":
                return this.chapters(node.book);
            case "chapter":
                return topHeadings(node.chapter).map(h => headingNode(node.book, node.chapter, h));
            case "heading":
                return node.children.map(h => ({ type: "heading", book: node.book, chapter: node.chapter, heading: h, children: [] }));
        }
    }

    private chapters(book: Book): Node[] {
        return book.chapters.map(chapter => ({ type: "chapter", book, chapter }));
    }

    getTreeItem(node: Node): vscode.TreeItem {
        switch (node.type) {
            case "book": {
                const item = new vscode.TreeItem(node.book.title, vscode.TreeItemCollapsibleState.Expanded);
                item.iconPath = new vscode.ThemeIcon("book");
                item.description = node.book.source;
                return item;
            }
            case "chapter": {
                const hasChildren = topHeadings(node.chapter).length > 0;
                const item = new vscode.TreeItem(node.chapter.title, hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
                item.iconPath = new vscode.ThemeIcon(node.chapter === node.book.chapters[0] && node.book.id === "x16" ? "list-unordered" : "file-text");
                item.command = openCommand({ book: node.book.id, chapter: node.chapter.id });
                item.tooltip = node.chapter.title;
                return item;
            }
            case "heading": {
                const item = new vscode.TreeItem(node.heading.text, node.children.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
                item.command = openCommand({ book: node.book.id, chapter: node.chapter.id, anchor: node.heading.anchor });
                item.tooltip = node.heading.text;
                return item;
            }
        }
    }
}

/** The headings one level below the chapter's title (usually h2), each with the level below it. */
function topHeadings(chapter: Chapter): Heading[] {
    const levels = chapter.headings.map(h => h.level);
    const titleLevel = levels.length && chapter.headings[0].level === Math.min(...levels) && levels.filter(l => l === levels[0]).length === 1 ? levels[0] : 0;
    const below = levels.filter(l => l > titleLevel);
    if (!below.length)
        return [];
    const top = Math.min(...below);
    return chapter.headings.filter(h => h.level === top);
}

function headingNode(book: Book, chapter: Chapter, heading: Heading): Node {
    const start = chapter.headings.indexOf(heading);
    const children: Heading[] = [];
    for (let i = start + 1; i < chapter.headings.length; i++) {
        const h = chapter.headings[i];
        if (h.level <= heading.level)
            break;
        if (h.level === heading.level + 1)
            children.push(h);
    }
    return { type: "heading", book, chapter, heading, children };
}

function openCommand(target: DocTarget): vscode.Command {
    return { command: "x16docs.showNode", title: "Open", arguments: [target] };
}
