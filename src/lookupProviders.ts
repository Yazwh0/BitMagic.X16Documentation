// What other extensions tell Look Up (Ctrl+F1) about their languages: given a document and a position, what's
// there. The language's own extension knows its words far better than a guess at the text does: BASIC's LOAD isn't
// the kernal's LOAD, and Prog8's cx16.VERA_ADDR_L is the register at $9F20.

import * as vscode from "vscode";
import type { ShowTarget } from "./api";

/** Given a document and a position, what to show for it, or undefined if there's nothing there. */
export type LookupProvider = (document: vscode.TextDocument, position: vscode.Position) =>
    ShowTarget | undefined | Thenable<ShowTarget | undefined>;

const providers = new Map<string, LookupProvider[]>();

export function registerLookupProvider(languageId: string, provider: LookupProvider): vscode.Disposable {
    const list = providers.get(languageId) ?? [];
    list.push(provider);
    providers.set(languageId, list);
    return new vscode.Disposable(() => {
        const current = providers.get(languageId);
        const at = current?.indexOf(provider) ?? -1;
        if (current && at >= 0)
            current.splice(at, 1);
    });
}

export function hasLookupProvider(languageId: string): boolean {
    return (providers.get(languageId)?.length ?? 0) > 0;
}

/**
 * Asks the document's language's providers, newest first, what's at the position. Undefined if there's no provider,
 * or none of them knows; a provider that throws is skipped.
 */
export async function lookupAt(document: vscode.TextDocument, position: vscode.Position): Promise<ShowTarget | undefined> {
    for (const provider of [...(providers.get(document.languageId) ?? [])].reverse()) {
        try {
            const target = await provider(document, position);
            if (target)
                return target;
        } catch {
            // a broken provider shouldn't stop look up working
        }
    }
    return undefined;
}
