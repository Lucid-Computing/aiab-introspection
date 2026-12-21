// Pages that change by themselves (a run in progress, a key on its way to the box) say how
// often, in seconds:
//
//   <meta name="live" content="3">
//
// This script fetches a fresh copy in the background, prepares it off screen and changes
// only the parts of <main> that differ, in one step, so a person watching sees the new
// state and nothing else: no reload, no jump of the scroll, no fold closing. A copy that is
// the same as the last one touches nothing. When the fresh copy carries no live meta the
// page is finished and the script stops. It waits while the tab is hidden, while a dialog,
// a dropdown or the busy overlay is open and while the user is typing in the page. When the
// server does not answer, the page stays as it is and, after a few tries, a small steady
// note says so.
//
// What a template or a script can say:
//   id="…"           the same element across copies, whatever came or went around it
//   data-live-keep   sent by the server, filled by a script: its inside is left alone
//   data-live-own    added by a script, never sent by the server: never removed
// After a swap that changed something, a "live:update" event lets scripts wire new elements.
(function (root) {
  "use strict";

  var ELEMENT = 1, TEXT = 3, COMMENT = 8;
  var writes = 0;  // every change made to the page; a refresh that finds nothing new makes none

  function key(n) { return n.nodeType === ELEMENT ? n.id || "" : ""; }
  function has(n, name) { return n.nodeType === ELEMENT && n.hasAttribute(name); }
  function same(a, b) { return a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b); }
  // For looking ahead: the same kind of thing, not only the same tag.
  function alike(a, b) {
    return same(a, b) && (a.nodeType !== ELEMENT || (a.getAttribute("class") || "") === (b.getAttribute("class") || ""));
  }

  // State that belongs to the page, not the server: a fold the user opened or closed, the
  // mark a script leaves on an element it has wired, a <select> that select.js stands in for.
  function local(el, name) {
    if (name === "open") return el.nodeName === "DETAILS";
    if (name === "data-wired" || name === "data-sel" || name === "data-confirmed") return true;
    return name === "hidden" && el.hasAttribute("data-sel");
  }

  function insert(parent, node, before) { writes++; parent.insertBefore(node, before); }
  function drop(parent, node) { var next = node.nextSibling; writes++; parent.removeChild(node); return next; }

  // Whether one of the next few siblings from `start` is the same kind of thing as `node`.
  function ahead(start, node) {
    for (var n = start, i = 0; n && i < 8; n = n.nextSibling, i++) if (!key(n) && alike(n, node)) return true;
    return false;
  }

  // Make the children of `from` match those of `to`, moving nodes out of `to` where needed.
  // An element with an id is only ever matched with the element of the same id, so a block
  // that appears or goes away leaves its neighbours as they are.
  function children(from, to) {
    var wanted = {}, have = {}, n, m;
    for (n = to.firstChild; n; n = n.nextSibling) if (key(n)) wanted[key(n)] = true;
    for (n = from.firstChild; n; n = n.nextSibling) if (key(n)) have[key(n)] = n;
    var a = from.firstChild, b = to.firstChild, next;
    function skipOwned() { while (a && has(a, "data-live-own")) a = a.nextSibling; }
    while (b) {
      next = b.nextSibling;
      skipOwned();
      if (key(b)) {
        m = have[key(b)];
        if (m && m.nodeName === b.nodeName) {
          // Whatever stood before it and is not expected later is gone.
          while (a && a !== m && !(key(a) && wanted[key(a)])) { a = has(a, "data-live-own") ? a.nextSibling : drop(from, a); }
          if (a === m) a = a.nextSibling; else insert(from, m, a);
          morph(m, b);
        } else insert(from, b, a);
      } else {
        while (a && key(a) && !wanted[key(a)]) { a = drop(from, a); skipOwned(); }
        if (!a || key(a)) insert(from, b, a);
        else if (same(a, b)) { morph(a, b); a = a.nextSibling; }
        else if (ahead(next, a)) insert(from, b, a);                       // b is new
        else if (ahead(a.nextSibling, b)) { a = drop(from, a); continue; }  // a went away
        else { n = a.nextSibling; writes++; from.replaceChild(b, a); a = n; }
      }
      b = next;
    }
    while (a) a = has(a, "data-live-own") ? a.nextSibling : drop(from, a);
  }

  // Patch `from` in place so it matches `to`.
  function morph(from, to) {
    if (from.nodeType === TEXT || from.nodeType === COMMENT) {
      if (from.data !== to.data) { writes++; from.data = to.data; }
      return;
    }
    if (from.nodeType !== ELEMENT || from.hasAttribute("data-live-keep")) return;
    var i, name;
    for (i = from.attributes.length - 1; i >= 0; i--) {
      name = from.attributes[i].name;
      if (!to.hasAttribute(name) && !local(from, name)) { writes++; from.removeAttribute(name); }
    }
    for (i = 0; i < to.attributes.length; i++) {
      name = to.attributes[i].name;
      if (local(from, name)) continue;
      if (from.getAttribute(name) !== to.attributes[i].value) { writes++; from.setAttribute(name, to.attributes[i].value); }
    }
    children(from, to);
  }

  /** Patch `from` to match `to`; answers how many changes that took (0: nothing touched). */
  function update(from, to) {
    var before = writes;
    morph(from, to);
    return writes - before;
  }

  var api = { update: update };
  if (typeof module !== "undefined" && module.exports) module.exports = api;  // the node test
  root.AiabLive = api;

  var document = root.document;
  if (!document || !document.querySelector) return;
  var meta = document.querySelector('meta[name="live"]');
  var main = document.querySelector("main");
  if (!meta || !main || !root.fetch || !root.DOMParser) return;
  var seconds = Math.max(1, parseFloat(meta.content) || 3);
  var FAILS_BEFORE_NOTE = 3, ANSWER_WITHIN = 20000;
  var timer = null, done = false, last = null, fails = 0, note = null;

  function busy() {
    var active = document.activeElement;
    if (active && main.contains(active) && active.matches("input, textarea, select, [contenteditable]")) return true;
    if (document.querySelector("dialog[open], .sel.is-open")) return true;
    var overlay = document.getElementById("busy");
    return !!(overlay && !overlay.hidden);
  }

  // After a few failures in a row, and wider apart each time, up to eight times the pace.
  function schedule() {
    if (timer || done) return;
    var slower = fails > 1 ? Math.min(8, Math.pow(2, fails - 1)) : 1;
    timer = setTimeout(tick, seconds * 1000 * slower);
  }

  function say(failed) {
    if (!failed && !note) return;
    if (!note) {
      note = document.createElement("p");
      note.className = "live-note";
      note.setAttribute("role", "status");
      note.textContent = "This page is not updating: the server does not answer. Still trying.";
      document.body.appendChild(note);
    }
    if (note.hidden === failed) note.hidden = !failed;
  }

  // The elements at the top of the window, with where they stand, so the swap can put the
  // first one that survives back where it was. Not when the page is at its top: there new
  // content should simply show.
  function anchors() {
    if (!(root.scrollY > 0)) return [];
    var found = [], all = main.querySelectorAll("*"), rect;
    for (var i = 0; i < all.length && found.length < 8; i++) {
      rect = all[i].getBoundingClientRect();
      if (rect.height > 0 && rect.top >= 0 && rect.top < root.innerHeight) found.push({ el: all[i], top: rect.top });
    }
    return found;
  }

  function swap(next) {
    var held = anchors(), style = document.documentElement.style, was = style.overflowAnchor;
    style.overflowAnchor = "none";  // the browser's own correction would add to ours
    var changed = update(main, next);
    if (changed) {
      for (var i = 0; i < held.length; i++) {
        if (!main.contains(held[i].el)) continue;
        var moved = held[i].el.getBoundingClientRect().top - held[i].top;
        if (moved) root.scrollBy(0, moved);
        break;
      }
    }
    style.overflowAnchor = was;
    return changed;
  }

  function tick() {
    timer = null;
    if (done) return;
    if (document.hidden || busy()) { schedule(); return; }
    var stop = root.AbortController ? new AbortController() : null;
    var late = stop ? setTimeout(function () { stop.abort(); }, ANSWER_WITHIN) : null;
    fetch(location.href, {
      cache: "no-store", credentials: "same-origin", headers: { "X-Live": "1" }, signal: stop ? stop.signal : undefined,
    })
      .then(function (response) {
        // Sent to the login page: the session ended, show it.
        if (response.redirected) { done = true; root.location.reload(); return null; }
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then(function (html) {
        clearTimeout(late);
        if (html === null) return;
        fails = 0; say(false);
        if (html === last) { schedule(); return; }  // nothing new: touch nothing
        var fresh = new DOMParser().parseFromString(html, "text/html");
        var next = fresh.querySelector("main");
        if (!next) throw new Error("no main");
        if (busy()) { schedule(); return; }
        last = html;
        if (swap(next)) document.dispatchEvent(new CustomEvent("live:update"));
        if (fresh.querySelector('meta[name="live"]')) schedule(); else done = true;
      })
      .catch(function () {
        // The server is away: keep what is shown, try again, and say so only if it lasts.
        clearTimeout(late);
        fails++;
        if (fails >= FAILS_BEFORE_NOTE) say(true);
        schedule();
      });
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden || done) return;
    clearTimeout(timer); timer = null; tick();
  });
  schedule();
})(typeof globalThis !== "undefined" ? globalThis : this);
