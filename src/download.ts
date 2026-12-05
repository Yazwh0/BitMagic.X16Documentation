// Gets the X16 docs from GitHub. x16-docs has no licence file, so the extension doesn't ship a copy: it
// downloads the Markdown and images of a release (or of master) into its own storage the first time they're
// needed, and again when there's a newer release.
//
// GitHub's API is used for three small calls (the latest release, master's commit, the file list); the files
// themselves come from raw.githubusercontent.com, which has no rate limit for anonymous use.

import * as fs from "fs/promises";
import * as path from "path";

export const docsRepo = "X16Community/x16-docs";
const userAgent = "BitMagic-X16Documentation";

export interface Installed {
    /** The git ref downloaded: a tag such as r49, or a commit. */
    ref: string;
    /** What to show: "r49", or "master (1a2b3c4)". */
    label: string;
    /** The setting it was downloaded for: latest, master, or a tag. */
    version: string;
    /** When, as an ISO date. */
    downloaded: string;
    folder: string;
}

const manifestName = "x16docs.json";

/** What a version setting means right now: the tag the latest release has, master's commit, or the tag given. */
export async function resolveVersion(version: string): Promise<{ ref: string; label: string }> {
    if (version === "latest" || version === "") {
        const release = await githubApi<{ tag_name: string }>(`repos/${docsRepo}/releases/latest`);
        return { ref: release.tag_name, label: release.tag_name };
    }
    if (version === "master" || version === "main") {
        const commit = await githubApi<{ sha: string }>(`repos/${docsRepo}/commits/${version}`);
        return { ref: commit.sha, label: `${version} (${commit.sha.substring(0, 7)})` };
    }
    return { ref: version, label: version };
}

export async function listReleases(): Promise<{ tag: string; date: string }[]> {
    const releases = await githubApi<{ tag_name: string; published_at: string; draft: boolean }[]>(`repos/${docsRepo}/releases?per_page=50`);
    return releases.filter(r => !r.draft).map(r => ({ tag: r.tag_name, date: r.published_at?.substring(0, 10) ?? "" }));
}

/** Downloads a ref into storage/<ref>, and returns it. Other versions in storage are removed once it's done. */
export async function download(storage: string, version: string, ref: string, label: string,
    progress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<Installed> {

    const tree = await githubApi<{ tree: { path: string; type: string }[]; truncated: boolean }>(
        `repos/${docsRepo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, signal);
    const files = tree.tree
        .filter(t => t.type === "blob")
        .map(t => t.path)
        .filter(p => /^[^/]+\.md$/i.test(p) && !/^readme\.md$/i.test(p) || /^images\//i.test(p));
    if (!files.some(f => f.toLowerCase().endsWith(".md")))
        throw new Error(`${docsRepo} at ${label} has no Markdown files`);

    const folderName = safeName(ref);
    const folder = path.join(storage, folderName);
    const partial = folder + ".partial";
    await fs.rm(partial, { recursive: true, force: true });
    await fs.mkdir(partial, { recursive: true });

    let done = 0;
    progress?.(0, files.length);
    await runLimited(files, 8, async file => {
        const url = `https://raw.githubusercontent.com/${docsRepo}/${encodeURIComponent(ref)}/${file.split("/").map(encodeURIComponent).join("/")}`;
        const response = await fetch(url, { headers: { "User-Agent": userAgent }, signal });
        if (!response.ok)
            throw new Error(`Couldn't download ${file} (${response.status} ${response.statusText})`);
        const target = path.join(partial, ...file.split("/"));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, Buffer.from(await response.arrayBuffer()));
        progress?.(++done, files.length);
    });

    const installed: Installed = { ref, label, version, downloaded: new Date().toISOString(), folder };
    await fs.writeFile(path.join(partial, manifestName), JSON.stringify({ ...installed, folder: undefined }, null, 2));
    await fs.rm(folder, { recursive: true, force: true });
    await fs.rename(partial, folder);

    // the old versions aren't needed any more
    for (const other of await fs.readdir(storage).catch(() => [] as string[]))
        if (other !== folderName)
            await fs.rm(path.join(storage, other), { recursive: true, force: true }).catch(() => undefined);

    return installed;
}

/** The downloaded versions, newest first. A folder without a manifest is an unfinished download, and is skipped. */
export async function installedVersions(storage: string): Promise<Installed[]> {
    const found: Installed[] = [];
    for (const name of await fs.readdir(storage).catch(() => [] as string[])) {
        const folder = path.join(storage, name);
        try {
            const manifest = JSON.parse(await fs.readFile(path.join(folder, manifestName), "utf8"));
            found.push({ ...manifest, folder });
        } catch {
            // not a finished download
        }
    }
    return found.sort((a, b) => b.downloaded.localeCompare(a.downloaded));
}

async function githubApi<T>(apiPath: string, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { "User-Agent": userAgent, "Accept": "application/vnd.github+json" };
    // CI sets this: runners share addresses, so they soon hit GitHub's limit on anonymous calls
    const token = process.env.X16DOCS_GITHUB_TOKEN;
    if (token)
        headers["Authorization"] = `Bearer ${token}`;
    const response = await fetch(`https://api.github.com/${apiPath}`, { headers, signal });
    if (response.status === 403 || response.status === 429)
        throw new Error("GitHub is limiting requests from this address for now. Try again later, or set bitMagicX16Documentation.localPath to a clone of x16-docs.");
    if (response.status === 404)
        throw new Error(`GitHub doesn't have ${apiPath.replace(/^repos\//, "")}: check the bitMagicX16Documentation.version setting.`);
    if (!response.ok)
        throw new Error(`GitHub said ${response.status} ${response.statusText} for ${apiPath}`);
    return await response.json() as T;
}

async function runLimited<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length)
            await work(items[next++]);
    });
    await Promise.all(workers);
}

function safeName(ref: string): string {
    return ref.replace(/[^A-Za-z0-9._-]/g, "_");
}
