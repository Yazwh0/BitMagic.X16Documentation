// Runs the integration tests (suite.ts) in VS Code: the installed one if CODE_EXE points at it, otherwise one
// @vscode/test-electron downloads. Each run gets a fresh profile, so the docs are downloaded from GitHub once
// during it. Build first: npm run compile.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runTests } from "@vscode/test-electron";

async function main() {
    const root = path.resolve(__dirname, "..", "..");
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "x16docs-itest-"));
    try {
        await runTests({
            vscodeExecutablePath: process.env.CODE_EXE || undefined,
            extensionDevelopmentPath: root,
            extensionTestsPath: path.join(__dirname, "suite"),
            launchArgs: [
                "--user-data-dir", path.join(profile, "user"),
                "--extensions-dir", path.join(profile, "extensions"),
                "--disable-workspace-trust",
                "--skip-welcome",
                "--skip-release-notes",
                "--new-window",
            ],
            extensionTestsEnv: { X16DOCS: process.env.X16DOCS ?? path.join(root, "upstream-x16-docs") },
        });
    } finally {
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
