// An entry as Markdown, for hovers in the language extensions and for the chat tool.

import { describeEntry } from "./search";
import { DocEntry } from "./types";

export interface EntryMarkdownOptions {
    /** A link to the full entry, eg a command: link that opens the reader. Left out if not given. */
    link?: string;
    linkText?: string;
    /** Leave out the details (Inputs, Affects, Bits and so on). */
    brief?: boolean;
}

export function entryMarkdown(e: DocEntry, options: EntryMarkdownOptions = {}): string {
    const lines: string[] = [];
    const aliases = e.aliases?.length && (e.kind === "kernal" || e.kind === "vera") ? ` (${e.aliases.filter(a => a !== e.name.replace("x", "")).join(", ")})` : "";
    lines.push(`**${escapeMarkdown(e.name)}**${escapeMarkdown(aliases)} · ${escapeMarkdown(describeEntry(e))}`);

    if (e.signature)
        lines.push("", "```text", e.signature, "```");
    if (e.summary)
        lines.push("", escapeMarkdown(e.summary));

    if (!options.brief && e.details?.length) {
        // a register with one field has it as its summary already
        const shown = e.details.filter(([k, v]) => !(k === "Bits" && !v.includes("; ")));
        const plain = shown.filter(([k]) => k !== "Bits");
        if (plain.length)
            lines.push("", plain.map(([k, v]) => `*${escapeMarkdown(k)}:* ${escapeMarkdown(v)}`).join("  \n"));
        const bits = shown.find(([k]) => k === "Bits");
        if (bits)
            lines.push("", "| Bits | |", "|-|-|", ...bits[1].split("; ").map(b => {
                const at = b.indexOf(": ");
                return `| ${escapeMarkdown(b.substring(0, at))} | ${escapeMarkdown(b.substring(at + 2))} |`;
            }));
    }

    if (options.link)
        lines.push("", `[${options.linkText ?? "Open in the X16 Reference"}](${options.link})`);
    return lines.join("\n");
}

export function escapeMarkdown(s: string): string {
    return s.replace(/([\\`*_{}\[\]<>#|])/g, "\\$1");
}
