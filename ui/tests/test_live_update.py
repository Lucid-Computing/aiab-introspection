"""assets/live.js keeps a page that changes by itself up to date without anyone seeing a
refresh. Its patching is checked in node on a stand-in DOM that counts writes
(live_update.cjs): a copy that says the same touches nothing, a block that comes or goes
leaves its neighbours and the reader's folds alone, and what scripts added stays."""

import shutil
import subprocess
from pathlib import Path

import pytest

from server.config import UI_ROOT

LIVE_JS = UI_ROOT / "assets" / "live.js"
CHECK = Path(__file__).with_name("live_update.cjs")


def test_a_refresh_changes_only_what_differs():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    done = subprocess.run(
        [node, str(CHECK), str(LIVE_JS)], capture_output=True, text=True, timeout=60
    )
    assert done.returncode == 0, done.stderr[-2000:]
    assert done.stdout.strip() == "ok"


def test_pages_name_their_blocks_and_scripts_mark_what_is_theirs():
    """What live.js relies on: ids on the run page's blocks and on the agreement rows, the
    marks on the elements scripts add, and no fade on the run map."""
    templates = UI_ROOT / "server" / "templates"
    run = (templates / "run.html").read_text()
    for block in ("run-result", "run-view", "run-map", "run-stepper", "run-now", "run-steps"):
        assert f'id="{block}"' in run, block
    assert 'id="agreement-{{ r.id }}"' in (templates / "agreements.html").read_text()
    assets = UI_ROOT / "assets"
    assert "data-live-own" in (assets / "notes.js").read_text()
    assert "data-live-own" in (assets / "select.js").read_text()
    css = (assets / "aiab.css").read_text()
    assert ".live-note" in css
    map_rules = [line for line in css.splitlines() if line.startswith(".map")]
    assert map_rules and not [line for line in map_rules if "transition" in line]
    # Confirm and busy listen on the document, so a form a refresh brought in still asks.
    base = (templates / "base.html").read_text()
    assert 'document.addEventListener("submit"' in base
    assert 'querySelectorAll("form[data-confirm]")' not in base
