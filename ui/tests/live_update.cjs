// Node check of assets/live.js (run by tests/test_live_update.py): the part that patches a
// page to match a fresh copy, on a small stand-in for the browser's DOM that counts every
// write. Prints "ok" or throws.
const assert = require("node:assert/strict");
const live = require(process.argv[2]);

let writes = 0;
class Node {
  constructor(type, name) { this.nodeType = type; this.nodeName = name; this.parentNode = null; this.kids = []; }
  get firstChild() { return this.kids[0] || null; }
  get nextSibling() { const k = this.parentNode ? this.parentNode.kids : []; return k[k.indexOf(this) + 1] || null; }
  detach() { if (this.parentNode) { const k = this.parentNode.kids; k.splice(k.indexOf(this), 1); this.parentNode = null; } }
  insertBefore(node, before) {
    writes++; node.detach();
    const at = before ? this.kids.indexOf(before) : this.kids.length;
    assert.ok(at >= 0, "insertBefore: not a child");
    this.kids.splice(at, 0, node); node.parentNode = this; return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  removeChild(node) { assert.equal(node.parentNode, this); writes++; node.detach(); return node; }
  replaceChild(node, old) { this.insertBefore(node, old); writes--; return this.removeChild(old); }
}
class Text extends Node {
  constructor(data) { super(3, "#text"); this._data = data; }
  get data() { return this._data; }
  set data(v) { writes++; this._data = v; }
}
class Element extends Node {
  constructor(name, attrs) { super(1, name.toUpperCase()); this.attributes = Object.entries(attrs || {}).map(([n, value]) => ({ name: n, value: String(value) })); }
  get id() { return this.getAttribute("id") || ""; }
  hasAttribute(n) { return this.attributes.some((a) => a.name === n); }
  getAttribute(n) { const a = this.attributes.find((x) => x.name === n); return a ? a.value : null; }
  setAttribute(n, v) { writes++; const a = this.attributes.find((x) => x.name === n); if (a) a.value = String(v); else this.attributes.push({ name: n, value: String(v) }); }
  removeAttribute(n) { writes++; this.attributes = this.attributes.filter((a) => a.name !== n); }
}
// h("div", {id: "x"}, child, "text", …)
function h(name, attrs, ...kids) {
  const el = new Element(name, attrs);
  for (const k of kids) { const node = typeof k === "string" ? new Text(k) : k; node.parentNode = el; el.kids.push(node); }
  return el;
}
const show = (n) => n.nodeType === 3 ? JSON.stringify(n.data)
  : `<${n.nodeName}${n.attributes.map((a) => ` ${a.name}=${JSON.stringify(a.value)}`).sort().join("")}>${n.kids.map(show).join("")}</>`;
const find = (n, id) => n.nodeType !== 1 ? null : n.id === id ? n : n.kids.reduce((hit, k) => hit || find(k, id), null);
function update(from, to) { writes = 0; const said = live.update(from, to); return { said, writes }; }

// A run page in small: the stepper, the "now" card and the steps fold; `finished` adds the
// result block above them, as the real page does.
function page({ step = 2, finished = false, error = false } = {}) {
  return h("main", {},
    "\n", h("h1", {}, "Run"), "\n",
    ...(finished ? [h("div", { class: "result", id: "run-result" }, h("p", {}, "No item was flagged")), "\n"] : []),
    h("div", { class: "runview", id: "run-view" },
      h("ol", { id: "run-stepper" }, ...[1, 2, 3].map((i) => h("li", { class: i < step ? "done" : i === step ? "running" : "waiting" }, `step ${i}`))),
      "\n",
      h("div", { class: "card", id: "run-now" },
        h("p", { class: "what" }, `doing step ${step}`), "\n",
        ...(error ? [h("p", { class: "form-message error" }, "it failed"), "\n"] : []),
        h("div", { class: "form-message" }, "verdict")),
      "\n",
      h("details", { id: "run-steps" }, h("summary", {}, "All steps"), h("pre", {}, "output"))),
    "\n");
}

// 1. Nothing changed: nothing touched.
let from = page(), r = update(from, page());
assert.deepEqual(r, { said: 0, writes: 0 }, "an identical copy must not touch the page");

// 2. One step moved on: only what differs is written, and every element stays the same object.
from = page({ step: 2 });
const stepper = find(from, "run-stepper"), items = [...stepper.kids];
r = update(from, page({ step: 3 }));
assert.equal(show(from), show(page({ step: 3 })));
assert.deepEqual(stepper.kids, items, "the steps are patched, not rebuilt");
assert.equal(r.writes, 3, "two class changes and one text");  // li 2, li 3, the card's line
assert.equal(r.said, r.writes);

// 3. The result block appears above: the run view below it is the same element, its fold
//    stays open as the reader left it, and only the new block was put in.
from = page({ step: 3 });
const view = find(from, "run-view"), steps = find(from, "run-steps"); steps.setAttribute("open", "");
r = update(from, page({ step: 3, finished: true }));
assert.ok(find(from, "run-view") === view, "the run view must not be rebuilt");
assert.ok(find(from, "run-steps") === steps, "nor the fold");
assert.ok(find(from, "run-steps").hasAttribute("open"), "an opened fold stays open");
assert.equal(r.writes, 2, "the result block and the line break after it");
assert.equal(from.kids.indexOf(find(from, "run-result")) < from.kids.indexOf(view), true);

// 4. And goes away again: the same.
r = update(from, page({ step: 3 }));
assert.equal(find(from, "run-view"), view);
assert.equal(find(from, "run-result"), null);
assert.equal(r.writes, 2);

// 5. A block without an id arrives between two others: the one after it is kept.
from = page();
const verdict = find(from, "run-now").kids.at(-1);
update(from, page({ error: true }));
assert.equal(find(from, "run-now").kids.at(-1), verdict, "the verdict box is the same element");
assert.equal(show(from), show(page({ error: true })));
update(from, page());
assert.equal(find(from, "run-now").kids.at(-1), verdict);
assert.equal(show(from), show(page()));

// 6. What a script added (data-live-own) stays; what a script fills (data-live-keep) is
//    not looked into; a fold follows the reader, not the server.
from = h("main", {},
  h("details", { id: "a", open: "" }, h("summary", {}, "sent open, closed by the reader")),
  h("details", { id: "b" }, h("summary", {}, "sent closed, opened by the reader")),
  h("div", { class: "browser-key", "data-live-keep": "" }, h("p", {}, "filled by sign.js")),
  h("select", { name: "who" }, h("option", {}, "everyone")));
find(from, "a").removeAttribute("open"); find(from, "b").setAttribute("open", "");
const select = from.kids[3]; select.setAttribute("data-sel", "1"); select.setAttribute("hidden", "");
const box = h("span", { class: "sel", "data-live-own": "" }, "everyone"); from.insertBefore(box, null);
const notes = h("div", { class: "notes-layer", "data-live-own": "" }, h("p", {}, "a post-it")); from.insertBefore(notes, null);
const before = show(from);
r = update(from, h("main", {},
  h("details", { id: "a", open: "" }, h("summary", {}, "sent open, closed by the reader")),
  h("details", { id: "b" }, h("summary", {}, "sent closed, opened by the reader")),
  h("div", { class: "browser-key", "data-live-keep": "" }),
  h("select", { name: "who" }, h("option", {}, "everyone"))));
assert.deepEqual(r, { said: 0, writes: 0 });
assert.equal(show(from), before);
assert.ok(from.kids.includes(notes) && from.kids.includes(box));

// 7. A block the server filled for a script and then stops sending does go.
r = update(from, h("main", {}, h("details", { id: "a" }), h("details", { id: "b" }), h("p", {}, "Signed")));
assert.equal(from.kids.some((k) => k.nodeType === 1 && k.getAttribute("class") === "browser-key"), false);
assert.ok(from.kids.includes(notes), "the notes stay");

// 8. Rows with ids: a new first row leaves the others as they are.
const rows = (ids) => h("tbody", {}, ...ids.map((id) => h("tr", { id: "agreement-" + id }, h("td", {}, id))));
from = rows(["bio", "cyber"]);
const bio = find(from, "agreement-bio");
r = update(from, rows(["new", "bio", "cyber"]));
assert.equal(find(from, "agreement-bio"), bio);
assert.equal(r.writes, 1);
r = update(from, rows(["cyber", "bio"]));  // a row gone and the order changed
assert.equal(show(from), show(rows(["cyber", "bio"])));
assert.equal(find(from, "agreement-bio"), bio);

console.log("ok");
