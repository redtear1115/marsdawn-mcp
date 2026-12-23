import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/create-draft-release.sh", import.meta.url));
const REPO = "example/marsdawn-mcp";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const RELEASE = { id: 394211086, draft: true, tag_name: "v0.2.2" };
const NOTES = `Built by [this run](https://github.com/${REPO}/actions/runs/12345) from commit \`${SHA}\`.

Smoke-tested against marsdawn 1.2.3 from the tap.
`;
const skip = spawnSync("jq", ["--version"]).error?.code === "ENOENT" ? "jq is not on PATH" : false;

const FAKE_GH = `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const tag = "v" + process.env.VERSION;
const endpoint = "repos/" + process.env.REPO + "/releases";
const filter = args.at(-1);
let fixture;
if (args[1] === "-X") {
  const body = args[11];
  assert.match(body, /^body=@.+$/);
  const notes = readFileSync(body.slice("body=@".length), "utf8");
  appendFileSync(process.env.CALLS, JSON.stringify({ command: "gh", args, notes }) + "\\n");
  assert.deepEqual(args, [
    "api", "-X", "POST", endpoint,
    "-f", "tag_name=" + tag, "-f", "target_commitish=" + process.env.SHA, "-f", "name=" + tag,
    "-F", body, "-F", "draft=true", "-F", "prerelease=false", "--jq", filter,
  ]);
  fixture = process.env.CREATE_JSON;
} else {
  appendFileSync(process.env.CALLS, JSON.stringify({ command: "gh", args }) + "\\n");
  assert.deepEqual(args, ["api", endpoint, "--paginate", "--jq", filter]);
  if (process.env.FAIL_LIST === "1") process.exit(23);
  fixture = process.env.LIST_JSON;
}
const result = spawnSync("jq", ["-r", filter, fixture], { stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
`;

const FAKE_CURL = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.CALLS, JSON.stringify({ command: "curl", args }) + "\\n");
process.exit(Number(process.env.CURL_STATUS));
`;

function runDraft(t, { response = RELEASE, list = [RELEASE], notes, curlStatus = 0, failList = false, omit } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "create-draft-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const asset = join(cwd, "marsdawn.mcpb");
  const outputPath = join(cwd, "github-output");
  const callsPath = join(cwd, "calls.jsonl");
  const createPath = join(cwd, "create.json");
  const listPath = join(cwd, "list.json");
  writeFileSync(join(cwd, "gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(cwd, "curl"), FAKE_CURL, { mode: 0o755 });
  writeFileSync(asset, "test bundle");
  writeFileSync(createPath, JSON.stringify(response));
  writeFileSync(listPath, JSON.stringify(list));

  const env = {
    ...process.env,
    PATH: [cwd, process.env.PATH].join(delimiter),
    TMPDIR: cwd,
    GH_TOKEN: "fake-token",
    VERSION: "0.2.2",
    REPO,
    SHA,
    RUN_ID: "12345",
    SERVER_URL: "https://github.com",
    MARSDAWN_VERSION: "1.2.3",
    GITHUB_OUTPUT: outputPath,
    CALLS: callsPath,
    CREATE_JSON: createPath,
    LIST_JSON: listPath,
    CURL_STATUS: String(curlStatus),
    FAIL_LIST: failList ? "1" : "0",
  };
  delete env.NOTES;
  if (notes !== undefined) env.NOTES = notes;
  if (omit) delete env[omit];

  const result = spawnSync("bash", [SCRIPT, asset], { cwd, env, encoding: "utf8" });
  assert.ifError(result.error);
  const calls = existsSync(callsPath) ? readFileSync(callsPath, "utf8").trimEnd().split("\n").map(JSON.parse) : [];
  const output = existsSync(outputPath) ? readFileSync(outputPath, "utf8") : undefined;
  return { ...result, cwd, asset, calls, output };
}

test("creates a draft, uploads by the response id, and confirms the listed id", { skip }, (t) => {
  const result = runDraft(t, { list: [RELEASE, { id: 123, tag_name: "v0.2.1" }] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "id=394211086\n");
  assert.match(result.stdout, /the release list shows draft id=394211086/);
  assert.match(result.stdout, /ok - draft v0\.2\.2 created, release id=394211086/);
  assert.deepEqual(result.calls.map(({ command }) => command), ["gh", "curl", "gh"]);
  const [create, upload, list] = result.calls;
  assert.deepEqual(create.args.slice(0, 10), [
    "api", "-X", "POST", `repos/${REPO}/releases`,
    "-f", "tag_name=v0.2.2", "-f", `target_commitish=${SHA}`, "-f", "name=v0.2.2",
  ]);
  assert.deepEqual(create.args.slice(12, 16), ["-F", "draft=true", "-F", "prerelease=false"]);
  assert.equal(create.notes, NOTES);
  assert.deepEqual(upload.args, [
    "-sS", "--fail-with-body", "-X", "POST",
    "-H", "Authorization: Bearer fake-token",
    "-H", "Accept: application/vnd.github+json",
    "-H", "Content-Type: application/octet-stream",
    "--data-binary", `@${result.asset}`,
    `https://uploads.github.com/repos/${REPO}/releases/394211086/assets?name=marsdawn.mcpb`,
    "-o", "/dev/null",
  ]);
  assert.deepEqual(list.args.slice(0, 4), ["api", `repos/${REPO}/releases`, "--paginate", "--jq"]);
});

test("continues by the response id when the release list lags (issue #27)", { skip }, (t) => {
  // The previous step failed exactly here with "found 0".
  const result = runDraft(t, { list: [] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "id=394211086\n");
  assert.match(result.stdout, /the release list doesn't show it yet \(known GitHub lag\); continuing by id/);
});

test("appends NOTES literally after a blank line", { skip }, (t) => {
  const notes = "Extra notes with `touch PWNED`, $(touch PWNED), and %s.\nSecond line.";
  const result = runDraft(t, { notes });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls[0].notes, `${NOTES}\n${notes}\n`);
  assert.equal(existsSync(join(result.cwd, "PWNED")), false);
});

test("rejects another id with the same tag even if the new draft is missing from the list", { skip }, (t) => {
  const result = runDraft(t, { list: [{ ...RELEASE, id: 987654321 }] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::[^\n]*987654321[^\n]*394211086/);
  assert.equal(result.output, undefined);
});

for (const [field, value, received] of [
  ["draft", false, /false/],
  ["tag_name", "v0.2.3", /v0\.2\.3/],
  ["id", "invalid-id", /invalid-id/],
]) {
  test(`rejects an invalid create response ${field} before uploading`, { skip }, (t) => {
    const result = runDraft(t, { response: { ...RELEASE, [field]: value } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /::error::.*from the create response, got/);
    assert.match(result.stderr, received);
    assert.deepEqual(result.calls.map(({ command }) => command), ["gh"]);
    assert.equal(result.output, undefined);
  });
}

test("reports the draft id and cleanup command on upload failure", { skip }, (t) => {
  const result = runDraft(t, { curlStatus: 22 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::draft with id=394211086 was created but the asset upload failed/);
  assert.ok(result.stderr.includes(`gh api -X DELETE repos/${REPO}/releases/394211086`));
  assert.deepEqual(result.calls.map(({ command }) => command), ["gh", "curl"]);
  assert.equal(result.output, undefined);
});

test("fails when gh cannot list releases", { skip }, (t) => {
  const result = runDraft(t, { failList: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::draft with id=394211086 was created but checking the release list failed/);
  assert.equal(result.output, undefined);
});

test("requires SHA before calling gh", (t) => {
  const result = runDraft(t, { omit: "SHA" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::SHA is required/);
  assert.deepEqual(result.calls, []);
  assert.equal(result.output, undefined);
});
