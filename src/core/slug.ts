// Heading anchors made the way GitHub makes them (github-slugger), so the docs' own #links work unchanged:
// lower case, anything but letters, digits, marks, underscores, hyphens and spaces dropped, spaces turned into
// hyphens, and a repeat of an anchor already used on the page gets -1, -2 and so on.

const unwanted = /[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu;

export function slug(text: string): string {
    return text.toLowerCase().replace(unwanted, "").replace(/ /g, "-");
}

/** Hands out anchors for one page, numbering repeats. */
export class Slugger {
    private readonly seen = new Map<string, number>();

    next(text: string): string {
        const base = slug(text);
        let result = base;
        while (this.seen.has(result)) {
            const n = this.seen.get(base)! + 1;
            this.seen.set(base, n);
            result = `${base}-${n}`;
        }
        this.seen.set(result, 0);
        return result;
    }
}
