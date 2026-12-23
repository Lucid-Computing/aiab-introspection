// The plan page while editing (plan.html). The builder frame saves by itself; this page shows
// when it last did, and waits for a pending save before it follows a link such as Sign.
// The frame posts {type: "aiab-plan", dirty, canSave, note, bad, digest, hold, caution} whenever
// that changes; the page posts {type: "aiab-plan-save"} back to have a pending save made at
// once. digest is the saved version's digest; hold and caution are the server's sign checks for it
// (plan_view.sign_hold, sign_caution): a string or null. All three are absent until the frame
// has loaded the plan. The digest under the name, the page's Sign and its two notices follow
// them, so they change on each save, not on each edit. A link or form on this page
// opens the site's confirm dialog when the changes cannot be saved (bad); closing the tab or
// typing another address with changes unsaved gets the browser's own prompt, which a page
// cannot replace.
(function () {
  var frame = document.getElementById("builder");
  var note = document.getElementById("plan-save-note");
  var digest = document.getElementById("plan-digest");
  var sign = document.getElementById("plan-sign");
  var held = document.getElementById("plan-sign-held");
  var holdNote = document.getElementById("plan-hold");
  var cautionNote = document.getElementById("plan-caution");
  var dialog = document.getElementById("confirm");
  if (!frame) return;
  var TEXT = "This plan has unsaved changes. Leaving loses them.";
  var dirty = false, bad = false, leaving = false;
  var next = null; // where to go once the pending save is done

  window.addEventListener("message", function (event) {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    var m = event.data;
    if (!m || m.type !== "aiab-plan") return;
    dirty = Boolean(m.dirty);
    bad = Boolean(m.bad);
    if (note) {
      note.textContent = m.note || "";
      note.classList.toggle("bad", bad);
    }
    // The note counts up every second; text that did not change is left alone, so it can be selected.
    if (digest && m.digest && digest.textContent !== String(m.digest)) digest.textContent = String(m.digest);
    if ("hold" in m) {
      var hold = m.hold ? String(m.hold) : "";
      if (sign) sign.hidden = Boolean(hold);
      if (held) {
        held.hidden = !hold;
        held.title = hold ? "Not ready to sign: " + hold : "";
      }
      show(holdNote, hold);
    }
    if ("caution" in m) show(cautionNote, m.caution ? String(m.caution) : "");
    if (next && (!dirty || bad)) {
      var go = next;
      next = null;
      if (dirty) ask(go);
      else { leaving = true; go(); }
    }
  });
  function show(el, text) {
    if (!el) return;
    var span = el.querySelector("span");
    if (span.textContent !== text) span.textContent = text;
    el.hidden = !text;
  }
  window.addEventListener("beforeunload", function (event) {
    if (dirty && !leaving) event.preventDefault();
  });
  // Saves what is pending, then goes; asks first when it cannot be saved.
  function leave(go) {
    if (bad) { ask(go); return; }
    next = go;
    frame.contentWindow.postMessage({ type: "aiab-plan-save" }, location.origin);
  }
  function ask(go) {
    if (!dialog || !dialog.showModal) { leaving = true; go(); return; }
    document.getElementById("confirm-text").textContent = TEXT;
    dialog.returnValue = "";
    dialog.addEventListener("close", function () {
      if (dialog.returnValue === "ok") { leaving = true; go(); }
    }, { once: true });
    dialog.showModal();
  }
  document.addEventListener("click", function (event) {
    if (!dirty || leaving) return;
    var link = event.target.closest ? event.target.closest("a[href]") : null;
    if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
    if ((link.getAttribute("href") || "").charAt(0) === "#") return;
    event.preventDefault();
    leave(function () { location.href = link.href; });
  }, true);
  document.addEventListener("submit", function (event) {
    if (!dirty || leaving) return;
    var form = event.target;
    if (form.closest("dialog") || form.dataset.leaveOk) return;
    event.preventDefault();
    var submitter = event.submitter;
    leave(function () { form.dataset.leaveOk = "1"; form.requestSubmit(submitter); });
  }, true);
})();
