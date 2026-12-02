// Pages that change by themselves (a run in progress, a key on its way to the box) used to
// reload every few seconds with a meta refresh. That flashes the page, closes open folds
// and jumps the scroll. Instead the page says how often it changes, in seconds:
//
//   <meta name="live" content="3">
//
// and this script fetches a fresh copy in the background and swaps only the parts of
// <main> that differ. When the fresh copy carries no live meta the page is finished and
// the script stops. It waits while the tab is hidden, while a dialog or the busy overlay
// is open and while the user is typing in the page. Parts that a script owns are marked
// data-live-keep and left alone; after every swap a "live:update" event lets scripts wire
// new elements.
(function () {
  "use strict";

  function same(a, b) {
    return a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a.id || "") === (b.id || "");
  }

  // State that belongs to the page, not the server: a fold the user opened (the server
  // never sets open) and the mark a script leaves on an element it has wired.
  function keep(el, name) {
    return (name === "open" && el.nodeName === "DETAILS") || name === "data-wired";
  }

  // Patch `from` in place so it matches `to`, moving nodes out of `to` where needed.
  function morph(from, to) {
    if (from.nodeType === Node.TEXT_NODE || from.nodeType === Node.COMMENT_NODE) {
      if (from.data !== to.data) from.data = to.data;
      return;
    }
    if (from.nodeType !== Node.ELEMENT_NODE || from.hasAttribute("data-live-keep")) return;
    var i, name;
    for (i = from.attributes.length - 1; i >= 0; i--) {
      name = from.attributes[i].name;
      if (!to.hasAttribute(name) && !keep(from, name)) from.removeAttribute(name);
    }
    for (i = 0; i < to.attributes.length; i++) {
      name = to.attributes[i].name;
      if (from.getAttribute(name) !== to.attributes[i].value) from.setAttribute(name, to.attributes[i].value);
    }
    var a = from.firstChild, b = to.firstChild, next, old;
    while (b) {
      next = b.nextSibling;
      if (a && same(a, b)) { morph(a, b); a = a.nextSibling; }
      else if (a && next && same(a, next)) { from.insertBefore(b, a); }
      else if (a) { old = a; a = a.nextSibling; from.replaceChild(b, old); }
      else { from.appendChild(b); }
      b = next;
    }
    while (a) { old = a; a = a.nextSibling; from.removeChild(old); }
  }

  // For the browser test in ui/tests/test_pages.py.
  window.AiabLive = { morph: morph };

  var meta = document.querySelector('meta[name="live"]');
  var main = document.querySelector("main");
  if (!meta || !main || !window.fetch || !window.DOMParser) return;
  var seconds = Math.max(1, parseFloat(meta.content) || 3);
  var timer = null, done = false;

  function busy() {
    var active = document.activeElement;
    if (active && main.contains(active) && active.matches("input, textarea, select, [contenteditable]")) return true;
    if (document.querySelector("dialog[open]")) return true;
    var overlay = document.getElementById("busy");
    return !!(overlay && !overlay.hidden);
  }

  function schedule() { if (!timer && !done) timer = setTimeout(tick, seconds * 1000); }

  function tick() {
    timer = null;
    if (done) return;
    if (document.hidden || busy()) { schedule(); return; }
    fetch(location.href, { cache: "no-store", credentials: "same-origin", headers: { "X-Live": "1" } })
      .then(function (response) {
        // Sent to the login page: the session ended, show it.
        if (response.redirected) { done = true; window.location.reload(); return null; }
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then(function (html) {
        if (html === null) return;
        var fresh = new DOMParser().parseFromString(html, "text/html");
        var next = fresh.querySelector("main");
        if (!next) throw new Error("no main");
        if (busy()) { schedule(); return; }
        morph(main, next);
        document.dispatchEvent(new CustomEvent("live:update"));
        if (fresh.querySelector('meta[name="live"]')) schedule(); else done = true;
      })
      .catch(function () { schedule(); });  // the server is away for a moment: try again
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden || done) return;
    clearTimeout(timer); timer = null; tick();
  });
  schedule();
})();
