// The admin storefront panel must never make its rebuild control VANISH. While a build runs (including the automatic one the
// Worker queues after a new code build) the control stays, disabled, with the reason; when idle it is live; the automatic build
// says it was internally triggered.   node test/deploy-panel.check.mjs
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>");
globalThis.document = dom.window.document; globalThis.window = dom.window;
globalThis.Node = dom.window.Node; globalThis.HTMLElement = dom.window.HTMLElement;
const { renderDeploymentStatus } = await import("../shared/scripts/admin/deployStatus.js");

let failures = 0;
const ok = (label, cond, detail = "") => { if (!cond) failures++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  " + detail}`); };
const base = { publishRef: "pub_aaaaaaaa", publishVersion: "pub_aaaaaaaa", liveVersion: "pub_aaaaaaaa", storefrontUrl: "https://example.test/p", deployError: null };
const buttons = (n) => [...n.querySelectorAll("button")].map((b) => ({ text: b.textContent, disabled: b.disabled }));
const noop = () => {};

// Idle and live: an enabled rebuild button.
let b = buttons(renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "verified", steps: [] } }, { onRetry: noop }));
ok("live and idle: 'Rebuild storefront' is offered and enabled", b.some((x) => x.text === "Rebuild storefront" && !x.disabled), JSON.stringify(b));

// Running (a person's build, or the automatic one): the control stays, disabled.
for (const [who, triggeredBy] of [["admin build", "me@example.com"], ["internally triggered build", "system:internal"]]) {
  for (const state of ["LIVE", "DEPLOYING", "PUBLISHED"]) {
    const node = renderDeploymentStatus({ ...base, state, build: { state: "running", triggeredBy, currentStep: "deploy", steps: [] } }, { onRetry: noop });
    b = buttons(node);
    ok(`${who} running (${state}): a rebuild control is still there, disabled, saying it is in progress`,
      b.length === 1 && b[0].disabled && /in progress/i.test(b[0].text), JSON.stringify(b));
  }
}

// Stable position: the control occupies the same place in the actions row whether it is idle or building.
const idle = renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "verified", steps: [] } }, { onRetry: noop });
const busy = renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "running", steps: [] } }, { onRetry: noop });
const lastBtn = (n) => [...n.querySelectorAll(".deploy-actions > *")].pop().tagName;
ok("the control keeps its slot (no layout jump) between idle and building", lastBtn(idle) === "BUTTON" && lastBtn(busy) === "BUTTON");

// Failed: retry stays offered and enabled.
b = buttons(renderDeploymentStatus({ ...base, liveVersion: "pub_old", state: "FAILED", build: { state: "failed", failedStep: "deploy", steps: [] }, deployError: "x" }, { onRetry: noop }));
ok("failed: 'Retry Deployment' is offered and enabled", b.some((x) => x.text === "Retry Deployment" && !x.disabled), JSON.stringify(b));

// A finished build while the public page still carries another version: never "rebuilding", says so plainly, Retry offered.
{
  const n = renderDeploymentStatus({ ...base, state: "PUBLISHED", liveVersion: "pub_old", build: { state: "verified", steps: [] } }, { onRetry: noop });
  ok("older page live, no build running: not 'rebuilding'", !/REBUILDING/.test(n.textContent), n.textContent);
  ok("it says the publish is not live yet and no build is running", /not live yet/.test(n.textContent) && /no build is running/.test(n.textContent));
  const pz = renderDeploymentStatus({ ...base, state: "PUBLISHED", liveVersion: "pub_old", backgroundJobsPaused: true, build: { state: "verified", steps: [] } }, { onRetry: noop });
  ok("with background jobs paused it says nothing will rebuild automatically", /paused, so nothing will rebuild it automatically/.test(pz.textContent) && !/paused/.test(n.textContent));
  ok("and Retry Deployment is offered and enabled", buttons(n).some((x) => x.text === "Retry Deployment" && !x.disabled));
}

// Marking.
const txt = (n) => n.textContent;
ok("an automatic build says it was internally triggered (running)",
  /Internally triggered/.test(txt(renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "running", triggeredBy: "system:internal", steps: [] } }, { onRetry: noop }))));
ok("an automatic build says it was internally triggered (finished)",
  /internally triggered/.test(txt(renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "verified", triggeredBy: "system:internal", steps: [] } }, { onRetry: noop }))));
ok("a person's build carries no 'internally triggered' note",
  !/nternally triggered/.test(txt(renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "verified", triggeredBy: "me@example.com", steps: [] } }, { onRetry: noop }))));

// Saved but not published: say so, offer Publish, and never when a build is running or nothing differs.
const unpub = (over, opts) => renderDeploymentStatus({ ...base, state: "LIVE", build: { state: "verified", steps: [] }, ...over }, opts);
let published = 0;
const withBtn = unpub({ unpublishedChanges: true }, { onRetry: noop, onPublish: () => { published++; } });
ok("unpublished changes: a clear notice is shown", /Unpublished changes/.test(withBtn.textContent) && /last published version/.test(withBtn.textContent));
const pubBtn = [...withBtn.querySelectorAll("button")].find((x) => x.textContent === "Publish changes");
ok("unpublished changes: a 'Publish changes' button is offered", Boolean(pubBtn));
pubBtn?.click();
ok("and it calls the publish flow", published === 1);
ok("no notice when nothing differs", !/Unpublished changes/.test(unpub({ unpublishedChanges: false }, { onRetry: noop, onPublish: noop }).textContent));
ok("no claim when the check was skipped (null)", !/Unpublished changes/.test(unpub({ unpublishedChanges: null }, { onRetry: noop, onPublish: noop }).textContent));
ok("no notice while a build is running", !/Unpublished changes/.test(unpub({ unpublishedChanges: true, build: { state: "running", steps: [] } }, { onRetry: noop, onPublish: noop }).textContent));

console.log(failures === 0 ? "\nDEPLOY PANEL CHECKS PASSED" : `\n${failures} DEPLOY PANEL CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
