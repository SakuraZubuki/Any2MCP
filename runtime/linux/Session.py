"""One reviewed binary on a private Xvfb display and accessibility bus."""

import json
import math
import os
import re
import signal
import subprocess
import sys
import time
import unicodedata


MAX_PATH = 32
MAX_CONTROLS = 128


class Failure(Exception):
    pass


def require(ok, code):
    if not ok:
        raise Failure(code)


def reply(**payload):
    data = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    require(size(data) < 256 * 1024, "LIMIT")
    sys.stdout.buffer.write(data.encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def size(text):
    return len(text.encode("utf-16-le")) // 2


def label(text):
    text = (text or "").strip()
    if size(text) > 120 or any(unicodedata.category(c) in ("Cc", "Cf") for c in text):
        return ""
    return text


def title(control):
    return unicodedata.normalize("NFC", " › ".join([*control.get("groups", []), control["label"]]))


def object_fields(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "INPUT")
    return result


def menu_scope(raw):
    require(len(raw.encode("utf-8")) <= 8192, "INPUT")
    values = json.loads(raw)
    require(isinstance(values, list) and len(values) <= 6
            and all(isinstance(s, str) and s and label(s) == s for s in values), "INPUT")
    require(len({unicodedata.normalize("NFC", s) for s in values}) == len(values), "INPUT")
    return frozenset(values)


def identifier_of(raw):
    return raw if re.fullmatch("[a-zA-Z][a-zA-Z0-9_.-]{0,95}", raw) else ""


def settle(seconds):
    # Bound event processing as well as the number of accessible objects.
    context = GLib.MainContext.default()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        for _ in range(48):
            if not context.iteration(False):
                break
        time.sleep(0.01)


def role_of(node):
    return node.get_role().value_name.removeprefix("ATSPI_ROLE_")


def available(node):
    states = node.get_state_set()
    require(not states.contains(S.DEFUNCT), "CONTROL")
    return states


def visible(states):
    return states.contains(S.SHOWING) and states.contains(S.VISIBLE)


def enabled(states):
    return states.contains(S.ENABLED) and states.contains(S.SENSITIVE)


def gtk4_interactive(states):
    return (visible(states) and states.contains(S.SENSITIVE) and not states.contains(S.ENABLED)
            and not any(states.contains(s) for s in (
                S.MODAL, S.TRANSIENT, S.STALE, S.READ_ONLY, S.INDETERMINATE,
                S.HAS_POPUP, S.EXPANDABLE)))


def contents_of(node):
    # Length and content arrive via separate calls. A display can update
    # between them. Retry the read only if its length actually moved.
    for _ in range(3):
        count = Atspi.Text.get_character_count(node)
        require(0 <= count <= 4096, "LIMIT")
        text = Atspi.Text.get_text(node, 0, count) if count else ""
        if count == Atspi.Text.get_character_count(node):
            break
    else:
        raise Failure("READ")
    require(text is not None and "\0" not in text, "READ")
    units = size(text)
    # GTK indexes Unicode code points, whereas Qt can use UTF-16 units.
    # Only trust an offset convention that accounts for the entire readback.
    require(units <= 4096, "LIMIT")
    require(count in (len(text), units), "READ")
    return text, count


def text_of(node):
    return contents_of(node)[0]


def selection(node, text, count):
    region = Atspi.Text.get_selection(node, 0)
    if not region or not 0 <= region.start_offset < region.end_offset <= count:
        return None
    start, end = region.start_offset, region.end_offset
    if count == len(text):
        selected = text[start:end]
    else:
        try:
            selected = text.encode("utf-16-le")[2 * start:2 * end].decode("utf-16-le")
        except UnicodeDecodeError:
            # The application reported a boundary inside a surrogate pair.
            return None
    return selected if Atspi.Text.get_text(node, start, end) == selected else None


def click(node):
    # Select a single semantic action, never an arbitrary action index.
    count = Atspi.Action.get_n_actions(node)
    require(0 <= count <= 12, "LIMIT")
    names = ("click", "press", "toggle", "activate")
    # Qt publishes Press and SetFocus as distinct actions. Never use focus
    # as an alternative to a missing or ambiguous press.
    if role_of(node) in ("BUTTON", "PUSH_BUTTON", "MENU_ITEM"):
        names += ("Press",)
    actions = [i for i in range(count) if Atspi.Action.get_action_name(node, i) in names]
    return actions[0] if len(actions) == 1 else None


# A toggle button may be momentary. Offer one press without promising a
# persistent boolean value. Only CHECK_BOX is a boolean setter.
BUTTONS = {"PUSH_BUTTON": "press", "TOGGLE_BUTTON": "press", "BUTTON": "press",
           "CHECK_BOX": "check", "RADIO_BUTTON": "radio"}
SKIP = {"MENU", "MENU_ITEM", "CHECK_MENU_ITEM", "RADIO_MENU_ITEM",
        "TOOL_BAR", "SCROLL_BAR", "LINK", "SEPARATOR", "HEADER", "TITLE_BAR"}
POPUPS = {"ALERT", "DIALOG", "FILE_CHOOSER", "FONT_CHOOSER",
          "POPUP_MENU", "WINDOW", "DOCUMENT_WEB", "EMBEDDED", "TOOL_TIP"}
PRIVATE = re.compile(r"password|passphrase|secret|credential|api[ _-]?key|"
                     r"\b(?:pin|token|otp)\b|密码|密碼|口令|验证码", re.I)
# Exclude dialogs, clipboard actions, file/session commands and dynamic lists.
# An eligible title alone never authorizes an action.
EXCLUDED = re.compile(
    r"\.\.\.|…|\b(?:cut|copy|paste|clipboard|preferences|settings|properties|help|"
    r"history|recent|bookmarks?|templates?|accounts?|print|save|open|close|quit|exit|"
    r"import|export|share|send|files?|folders?|windows?|new|run|execute|terminal|plugins?)\b",
    re.I,
)
KEYPAD = {**{key: key for key in "0123456789+-*/="}, "−": "-", "×": "*", "÷": "/"}
STEP = re.compile(r"(Increase|Decrease) ([a-z][a-z0-9]*(?: [a-z0-9]+)*)", re.I | re.ASCII)
CHOICE = re.compile(r"[a-z0-9]+(?:[./-][a-z0-9]+)? ([a-z][a-z0-9]{1,23})", re.I | re.ASCII)
COMMAND = re.compile(r"\b(?:play|tap|pause|stop|start|record|delete|reset|increase|decrease)\b",
                     re.I | re.ASCII)


def sole_action(node, name):
    return ("Action" in node.get_interfaces() and Atspi.Action.get_n_actions(node) == 1
            and Atspi.Action.get_action_name(node, 0) == name)


def safe_command(name):
    return (name and label(name) == name and "›" not in name and not PRIVATE.search(name)
            and not EXCLUDED.search(name) and not COMMAND.search(name))


def dialog_item(heading, item):
    suffix = re.fullmatch(r"(.+?)(?:\.\.\.|…)", item)
    return (safe_command(heading) and suffix and not suffix[1].endswith(".")
            and safe_command(suffix[1]) and label(item) == item)


def dialog_scope(raw):
    require(len(raw.encode("utf-8")) <= 8192, "INPUT")
    pair = json.loads(raw)
    require(isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, str) for v in pair)
            and dialog_item(*pair), "INPUT")
    return pair


def dialog_items(session, bar, scope, expanded=False):
    """Read direct GTK leaves only. A description never grants a menu target."""
    if (not scope or session.app is None or session.app.get_toolkit_name() != "gtk"
            or not enabled(available(bar))):
        return

    def unique(parent, role, limit, showing):
        count = parent.get_child_count()
        require(0 <= count <= limit, "LIMIT")
        items = []
        for i in range(count):
            node = parent.get_child_at_index(i)
            session.owner(node)
            name = node.get_name() or ""
            items.append((unicodedata.normalize("NFC", label(name)), name, node, i))
        for normalized, name, node, i in items:
            if (not normalized or sum(n == normalized for n, *_ in items) != 1
                    or role_of(node) != role):
                continue
            states = available(node)
            if (enabled(states) and states.contains(S.VISIBLE) and states.contains(S.SHOWING) == showing
                    and not states.contains(S.MODAL) and node.get_parent() == parent
                    and not states.contains(S.TRANSIENT) and sole_action(node, "click")):
                yield name, node, i

    for name, heading, i in unique(bar, "MENU", 32, True):
        if name in scope and safe_command(name):
            for item, leaf, j in unique(heading, "MENU_ITEM", 128, expanded):
                if dialog_item(name, item) and leaf.get_child_count() == 0:
                    yield [name, item], heading, leaf, [i, j]


def inside(bounds, rect):
    return (0 < bounds.width <= rect.width and 0 < bounds.height <= rect.height
            and rect.x <= bounds.x <= rect.x + rect.width - bounds.width
            and rect.y <= bounds.y <= rect.y + rect.height - bounds.height)


class SelectionText:
    """One approved draft on a private X display. No general clipboard or menu API."""

    def __init__(self):
        self.nodes = self.paths = None
        self.stage = "empty"

    def inspect(self, snap):
        s = snap.session
        require(s.menus is None and snap.bar and not snap.targets and not snap.fields
                and not snap.dialog and not snap.calculation and len(snap.canvases) == 1
                and snap.caption.strip() and available(snap.window).contains(S.ACTIVE)
                and s.app.get_toolkit_name() == "gtk", "SELECTION")
        body, path = snap.canvases[0]
        nodes, paths = {"body": body}, {"body": path}

        def children(parent, base):
            count = parent.get_child_count()
            snap.count += count
            require(0 <= count <= 128 and snap.count <= 480 and len(base) < MAX_PATH, "LIMIT")
            for i in range(count):
                n = parent.get_child_at_index(i)
                s.owner(n)
                yield n, base + [i]

        def add(key, n, p):
            require(key not in nodes and not n.get_child_count() and sole_action(n, "click"),
                    "SELECTION")
            nodes[key], paths[key] = n, p

        # Resolve exact, unique semantic controls. Never guess by ordinal or coordinates.
        headings = [(n, p) for n, p in children(*snap.bar)
                    if role_of(n) == "MENU" and n.get_name() == "Edit"]
        require(len(headings) == 1 and visible(available(headings[0][0])), "SELECTION")
        for n, p in children(*headings[0]):
            if role_of(n) == "MENU_ITEM" and n.get_name() == "Select All":
                states = available(n)
                require(enabled(states) and states.contains(S.VISIBLE), "SELECTION")
                add("selectAll", n, p)
        for toolbar, base in snap.toolbars:
            for item, p in children(toolbar, base):
                if role_of(item) == "PANEL" and item.get_child_count() == 1:
                    item, p = next(children(item, p))
                name = item.get_name()
                if role_of(item) == "BUTTON" and name in ("Undo", "Redo", "Cut", "Copy", "Paste"):
                    require(visible(available(item)), "SELECTION")
                    add(name.lower(), item, p)
        require(len(nodes) == 7, "SELECTION")
        if self.nodes is None:
            self.nodes, self.paths = nodes, paths
        require(nodes == self.nodes and paths == self.paths, "SELECTION")
        selected = self.stage in ("selected", "verified")
        require(selected or available(body).contains(S.FOCUSED), "SELECTION")
        for key, expected in (("undo", self.stage != "empty"), ("redo", False),
                              ("copy", selected), ("cut", selected), ("paste", True)):
            require(enabled(available(nodes[key])) == expected, "SELECTION")
        control = dict(kind="multiline", role="DRAWING_AREA", label="Document", identifier="",
                       path=path, disabled=False, selection=paths)
        if self.stage == "verified":
            text = self.primary.wait_for_text()
            require(text and size(text) <= 512 and self.clip.wait_for_text() == text, "READ")
            control["value"] = text
        snap.targets.append((control, body))

    def write(self, session, before, value):
        require(self.stage == "empty" and value.strip(), "SELECTION")
        os.environ["NO_AT_BRIDGE"] = "1"  # The clipboard helper is not another application.
        from gi.repository import Gtk, Gdk
        self.primary = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
        self.clip = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)

        def press(key):
            n = self.nodes[key]
            session.owner(n)
            require(session.window() == before.window and enabled(available(n))
                    and sole_action(n, "click") and Atspi.Action.do_action(n, 0), "ACTION")
            settle(0.35)

        def empty():
            require(self.primary.wait_for_text() is None and self.clip.wait_for_text() is None,
                    "SELECTION")

        # A pre-existing selection, undo history, or non-empty document stops the edit.
        empty()
        press("selectAll")
        empty()
        body = self.nodes["body"]
        if not available(body).contains(S.FOCUSED):
            require(session.window() == before.window and Atspi.Component.grab_focus(body), "CONTROL")
            settle(0.15)
        require(Snapshot(session).view == before.view, "CONTROL")
        self.clip.set_text(value, -1)
        try:
            settle(0.08)
            require(self.clip.wait_for_text() == value and Snapshot(session).view == before.view,
                    "CONTROL")
            press("paste")
        finally:
            self.clip.clear()
        self.stage = "pasted"
        empty()
        Snapshot(session)
        press("selectAll")
        self.stage = "selected"
        Snapshot(session)
        # Erase the input before reading the application-owned selection and a fresh copy.
        require(self.primary.wait_for_text() == value and self.clip.wait_for_text() is None, "READ")
        press("copy")
        self.stage = "verified"
        observed = Snapshot(session)
        require(observed.targets[0][0]["value"] == value, "READ")
        return observed


class TableDialog:
    """One reviewed GTK menu launch, one edit, one append to the original frame."""

    def __init__(self, pair):
        self.pair = pair
        self.origin = self.child = self.dialog = None
        self.value = ""
        self.row = None

    def tree(self, session, root):
        count = 0

        def visit(parent, path):
            nonlocal count
            children = parent.get_child_count()
            count += children
            require(0 <= children and count <= 480 and (not children or len(path) < MAX_PATH), "LIMIT")
            for i in range(children):
                node = parent.get_child_at_index(i)
                session.owner(node)
                role, states = role_of(node), available(node)
                require(role != "PASSWORD_TEXT", "PROTECTED")
                require(node.get_parent() == parent and not states.contains(S.MODAL)
                        and role not in POPUPS and role != "FRAME"
                        and "Window" not in node.get_interfaces(), "WINDOW")
                if not visible(states):
                    require(root == session.frame or role in ("SCROLL_BAR", "TABLE_COLUMN_HEADER"), "WINDOW")
                    continue
                name = node.get_name() or ""
                require(not PRIVATE.search(" ".join([name, node.get_description() or "",
                                                     node.get_accessible_id() or ""])), "PROTECTED")
                p = path + [i]
                yield node, p, role, states, name
                if root != session.frame or role not in ("MENU_BAR", "TABLE"):
                    yield from visit(node, p)
        yield from visit(root, [])

    def table(self, session, table):
        api = Atspi.Table
        require("Table" in table.get_interfaces(), "READ")
        count = api.get_n_columns(table)
        rows = int(self.row is not None)
        require(1 <= count <= 16 and api.get_n_rows(table) == rows
                and table.get_child_count() == count * (1 + rows), "READ")

        def part(node, index, role):
            session.owner(node)
            states = available(node)
            require(role_of(node) == role and node.get_parent() == table
                    and table.get_child_at_index(index) == node and not node.get_child_count()
                    and visible(states) and not states.contains(S.EDITABLE)
                    and not states.contains(S.MODAL), "READ")
            return node.get_name() or ""

        headers, columns, cells, values = [], [], [], []
        for i in range(count):
            header = api.get_column_header(table, i)
            name = part(header, i, "TABLE_COLUMN_HEADER")
            require(name and label(name) == name and not PRIVATE.search(name), "READ")
            columns.append(name)
            headers.append(header)
            if rows:
                cell = api.get_accessible_at(table, 0, i)
                name = part(cell, count + i, "TABLE_CELL")
                value = text_of(cell) if "Text" in cell.get_interfaces() else ""
                require(name == value, "READ")
                cells.append(cell)
                values.append(value)
        if rows:
            require(any(v.strip() for v in values) and (not self.row or self.row == (cells, values)),
                    "READ")
            self.row = (cells, values)
        return headers, columns, values

    def frame(self, session, expanded=False):
        frame = session.frame
        name = frame.get_name()
        require(name and label(name) == name and not PRIVATE.search(name)
                and frame.get_parent() == session.app and enabled(available(frame)), "WINDOW")
        parts, layout = {}, []
        for node, path, role, states, _ in self.tree(session, frame):
            layout.append((node, path, role))
            if role in ("MENU_BAR", "TABLE"):
                require(role not in parts and enabled(states), "WINDOW")
                parts[role] = (node, path)
        require(len(parts) == 2, "WINDOW")
        table, table_path = parts["TABLE"]
        headers, columns, values = self.table(session, table)
        bar, path = parts["MENU_BAR"]
        choices = dialog_items(session, bar, [self.pair[0]], expanded)
        matches = [entry for entry in choices if entry[0] == self.pair]
        require(len(path) + 2 <= MAX_PATH and len(matches) == 1, "CONTROL")
        _, heading, leaf, indices = matches[0]
        info = dict(frame=name, menuPath=path + indices, tablePath=table_path, columns=columns)
        # Appending can replace unrelated status labels in the frame.
        ancestors = [(node, p, role) for node, p, role in layout
                     if p == path[:len(p)] or p == table_path[:len(p)]]
        origin = (info, ancestors, heading, leaf, headers)
        if self.origin is None:
            self.origin = origin
        require(origin == self.origin, "CONTROL")
        return info, values, leaf if expanded else heading

    def application(self, session):
        session.owner(session.app)
        require(session.desktop.get_child_count() == 1 and session.desktop.get_child_at_index(0) == session.app
                and session.app.get_toolkit_name() == "gtk" and role_of(session.app) == "APPLICATION",
                "WINDOW")

    def open(self, session):
        session.frame = session.window()
        for expanded in (False, True):
            self.application(session)
            _, _, target = self.frame(session, expanded)
            require(session.window() == session.frame and available(session.frame).contains(S.ACTIVE)
                    and visible(available(target)) and enabled(available(target)), "CONTROL")
            require(Atspi.Action.do_action(target, 0), "ACTION")
            settle(0.25 if expanded else 0.12)

    def window(self, session):
        session.verify()
        app = session.app
        self.application(session)
        app.clear_cache()
        require(app.get_child_count() == 2 and app.get_child_at_index(0) == session.frame, "WINDOW")
        dialog = app.get_child_at_index(1)
        for node, role in ((session.frame, "FRAME"), (dialog, "DIALOG")):
            session.owner(node)
            states = available(node)
            require(node.get_parent() == app and role_of(node) == role and enabled(states)
                    and visible(states) and not states.contains(S.ICONIFIED) and not states.contains(S.MODAL)
                    and states.contains(S.ACTIVE) == (role == "DIALOG"), "WINDOW")
        require(self.dialog is None or self.dialog == dialog, "WINDOW")
        self.dialog = dialog
        return dialog

    def inspect(self, snap):
        info, snap.lines, _ = self.frame(snap.session)
        require(snap.caption and label(snap.caption) == snap.caption and not PRIVATE.search(snap.caption),
                "WINDOW")
        checks, layout = [], []
        for node, path, role, states, name in self.tree(snap.session, snap.window):
            # An embedded preview may acquire transient cells. It is neither
            # the destination table nor a source of actionable controls.
            if role == "TABLE_CELL":
                require(role_of(node.get_parent()) == "TABLE" and not node.get_child_count()
                        and not states.contains(S.EDITABLE), "WINDOW")
                continue
            require(enabled(states) and not states.contains(S.TRANSIENT) and not states.contains(S.HAS_POPUP)
                    and not states.contains(S.INDETERMINATE), "CONTROL")
            layout.append((node, path, role, name, states.contains(S.CHECKED)))
            if role in ("PANEL", "FILLER", "SCROLL_PANE", "VIEWPORT", "TOGGLE_BUTTON", "TABLE"):
                continue
            require(not node.get_child_count(), "WINDOW")
            if role == "CHECK_BOX":
                require(name and label(name) == name and len(checks) < 16, "CONTROL")
                checks.append(dict(path=path, label=name, checked=states.contains(S.CHECKED)))
            elif role in ("BUTTON", "PUSH_BUTTON"):
                if safe_command(name) and sole_action(node, "click"):
                    snap.control(node, role, states, path, [])
            elif role == "TEXT":
                require(not snap.fields and states.contains(S.EDITABLE) and not states.contains(S.READ_ONLY)
                        and {"Text", "EditableText"} <= set(node.get_interfaces()), "CONTROL")
                snap.control(node, role, states, path, [])
            else:
                require(role in ("LABEL", "STATIC", "SCROLL_BAR", "TABLE_COLUMN_HEADER"), "WINDOW")
        snap.targets.sort(key=lambda pair: pair[0]["kind"] == "press")
        require(2 <= len(snap.targets) <= 16 and snap.targets[0][0].get("value") == self.value
                and len({title(c) for c, _ in snap.targets}) == len(snap.targets), "CONTROL")
        child = (snap.caption, layout, [{**c, "value": None} for c, _ in snap.targets])
        if self.child is None:
            self.child = child
        require(child == self.child, "CONTROL")
        return {**info, "checks": checks}


class Snapshot:
    def __init__(self, session):
        self.session = session
        self.count = self.length = self.fields = 0
        self.targets = []
        self.calculation = None
        self.key_labels = []
        self.lines = []
        self.clocks = []
        self.menus = []
        self.dialog_items = []
        self.bar = None
        self.toolbars, self.canvases = [], []
        self.popups = {}
        self.window = session.table_dialog.window(session) if session.table_dialog else session.window()
        self.gtk4 = None
        if session.app is not None and session.app.get_toolkit_name() == "GTK":
            version = session.app.get_toolkit_version() or ""
            if re.fullmatch(r"4\.[0-9]+\.[0-9]+", version):
                self.gtk4 = version
        self.caption = self.window.get_name() or ""
        require(size(self.caption) <= 240, "LIMIT")
        self.dialog = not session.table_dialog and role_of(self.window) == "DIALOG"
        if session.table_dialog:
            details = session.table_dialog.inspect(self)
        elif self.dialog:
            require(self.caption == session.dialog_title, "WINDOW")
            self.dialog_fields(self.window, [])
            require(1 <= len(self.targets) <= 16 and
                    any(c["kind"] == "range" and not c["disabled"] for c, _ in self.targets),
                    "WINDOW")
        else:
            self.visit(self.window, [], [])
        if session.selection:
            session.selection.inspect(self)
        elif self.bar is not None:
            self.menu_items(*self.bar, [])
        self.keypad = self.gtk4_keypad()
        self.steppers = [] if self.keypad else self.gtk4_steppers()
        self.choices = () if self.keypad else self.gtk4_choices()
        self.document = self.gtk4_document()
        if session.draft is not None:
            require(self.document == session.draft[0], "CONTROL")
        if self.document:
            self.targets[0][0]["disabled"] = False
        self.view = dict(title=self.caption, controls=[c for c, _ in self.targets], lines=self.lines)
        # The raw view (including the displayed digits) remains authoritative
        # inside the bridge. Only annotate one inert, wall-time-correlated leaf.
        if len(self.clocks) == 1 and session.menus is None and len(self.targets) == 1:
            control = self.targets[0][0]
            name, node, info = self.clocks[0]
            if (control["kind"] == "multiline" and not control["disabled"]
                    and self.calculation is None and session.clock_matches(name, node)):
                self.view["clock"] = info
        if self.calculation is not None:
            self.view["calculation"] = self.calculation
        if session.menus is not None:
            self.view["menus"] = self.menus
            if self.dialog_items:
                self.view["dialogItems"] = self.dialog_items
        if session.table_dialog:
            self.view["dialog"] = details

    def add_text(self, text, line=False):
        self.length += len(text.encode("utf-8"))
        require(self.length <= 16384, "LIMIT")
        if line and text.strip():
            require(len(self.lines) < 180, "LIMIT")
            self.lines.append(text)

    def inline(self, node, path):
        # Qt may expose a child widget inside an existing layout as a
        # Dialog or Frame. Never accept top-level or independently operable
        # windows, or an element outside the parent's screen bounds.
        if (len(path) < 2 or self.session.app.get_toolkit_name() != "Qt" or node.get_name()
                or "Window" in node.get_interfaces() or "Component" not in node.get_interfaces()
                or "Action" not in node.get_interfaces() or Atspi.Action.get_n_actions(node) != 0):
            return False
        states = available(node)
        if any(states.contains(s) for s in (S.MODAL, S.ACTIVE, S.FOCUSABLE, S.RESIZABLE, S.TRANSIENT)):
            return False
        parent = node.get_parent()
        self.session.owner(parent)
        if parent == self.window or role_of(parent) not in ("FILLER", "PANEL", "DIALOG"):
            return False
        bounds = Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN)
        for ancestor in (parent, self.window):
            rect = Atspi.Component.get_extents(ancestor, Atspi.CoordType.SCREEN)
            if not inside(bounds, rect):
                return False
        return True

    def dialog_fields(self, parent, path):
        # A standalone Qt dialog is a field surface only. Do not offer
        # actions on the parent, palettes, menu items or confirmation buttons.
        count = parent.get_child_count()
        require(0 < count <= 479 - self.count and len(path) < MAX_PATH, "LIMIT")
        self.count += count
        bounds = Atspi.Component.get_extents(parent, Atspi.CoordType.SCREEN)
        for i in range(count):
            node = parent.get_child_at_index(i)
            self.session.owner(node)
            role, states = role_of(node), available(node)
            children = node.get_child_count()
            require(role != "PASSWORD_TEXT", "PROTECTED")
            require(node.get_parent() == parent and not states.contains(S.TRANSIENT)
                    and not states.contains(S.MODAL) and "Window" not in node.get_interfaces()
                    and role in ("FILLER", "PANEL", "LABEL", "STATIC", "BUTTON", "PUSH_BUTTON",
                                 "TEXT", "ENTRY", "SLIDER", "SPIN_BUTTON")
                    and (children == 0 or role in ("PANEL", "FILLER")), "WINDOW")
            if not visible(states):
                require(not children, "WINDOW")
                continue
            require("Component" in node.get_interfaces()
                    and inside(Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN), bounds),
                    "WINDOW")
            if children:
                require(enabled(states) and "Action" in node.get_interfaces()
                        and Atspi.Action.get_n_actions(node) == 0, "WINDOW")
                self.dialog_fields(node, path + [i])
            elif role in ("TEXT", "ENTRY", "SLIDER", "SPIN_BUTTON"):
                require(not states.contains(S.MULTI_LINE), "WINDOW")
                self.control(node, role, states, path + [i], [])
            elif role in ("LABEL", "STATIC"):
                self.add_text(node.get_name() or "", True)

    def visit(self, node, path, groups):
        self.count += 1
        require(self.count <= 480 and len(path) <= MAX_PATH, "LIMIT")
        self.session.owner(node)
        role = role_of(node)
        if role == "MENU_BAR":
            if (self.session.selection or self.session.menus is not None) and visible(available(node)):
                require(self.bar is None, "WINDOW")
                self.bar = (node, path)
            return
        if self.session.selection and role == "TOOL_BAR" and visible(available(node)):
            self.toolbars.append((node, path))
        if role in SKIP:
            return
        states = available(node)
        if not visible(states):
            return
        require(role != "PASSWORD_TEXT", "PROTECTED")
        require(not states.contains(S.MODAL), "WINDOW")
        if role in POPUPS or (role == "FRAME" and path):
            require(role in ("FRAME", "DIALOG") and self.inline(node, path), "WINDOW")
        # GTK can embed a chooser inside the sole application frame.
        if role == "COLOR_CHOOSER":
            require(path and "Window" not in node.get_interfaces(), "WINDOW")

        if self.session.selection and role == "DRAWING_AREA" and enabled(states):
            binding = self.session.selection.nodes
            if states.contains(S.FOCUSED) or (binding and binding["body"] == node):
                require(states.contains(S.FOCUSABLE) and not states.contains(S.READ_ONLY)
                        and not states.contains(S.EDITABLE) and not node.get_name() and not node.get_description() and not node.get_child_count()
                        and "Component" in node.get_interfaces()
                        and not {"Action", "Text", "EditableText"}.intersection(node.get_interfaces()),
                        "SELECTION")
                self.canvases.append((node, path))

        # A drawn result may expose its value as an accessible description.
        # Only accept a unique passive leaf with a bounded integer answer.
        if role == "DRAWING_AREA" and node.get_name() == "Calculation result":
            require(self.calculation is None and path and not node.get_child_count()
                    and not states.contains(S.EDITABLE)
                    and not {"Action", "EditableText"}.intersection(node.get_interfaces()), "READ")
            value = node.get_description() or ""
            require(re.fullmatch(r"(?:= (?:0|−?[1-9][0-9]{0,11}))?", value), "READ")
            self.calculation = dict(path=path, value=value)
            return

        # An edit bar may represent expressions or commands. Observe its
        # displayed text only, even if the toolkit also offers EditableText.
        if role in ("LABEL", "STATIC", "STATUS_BAR", "EDITBAR"):
            if role == "EDITBAR":
                require(not PRIVATE.search(node.get_name() or ""), "PROTECTED")
            if "Text" in node.get_interfaces():
                self.add_text(text_of(node), True)
            else:
                name = node.get_name() or ""
                self.add_text(name, True)
                if (self.session.menus is None and role == "LABEL" and re.fullmatch(r"[0-9]{2}:[0-9]{2}:[0-9]{2}", name)
                        and states.contains(S.READ_ONLY) and not states.contains(S.EDITABLE)
                        and not states.contains(S.FOCUSABLE) and not node.get_child_count()
                        and not node.get_description()
                        and not set(node.get_interfaces()) - {"Accessible", "Component", "Action"}
                        and ("Action" not in node.get_interfaces() or Atspi.Action.get_n_actions(node) == 0)):
                    ident = identifier_of(node.get_accessible_id() or "")
                    if ident:
                        self.clocks.append((name, node, dict(line=len(self.lines) - 1,
                                                             path=path, identifier=ident)))
            if role != "STATUS_BAR":
                return

        if role in BUTTONS or role in ("TEXT", "ENTRY", "SLIDER", "SPIN_BUTTON"):
            self.control(node, role, states, path, groups)
            return

        if role in ("PANEL", "GROUPING", "SPLIT_PANE", "SECTION"):
            name = label(node.get_name())
            if name:
                require(len(groups) < 6, "LIMIT")
                groups = groups + [name]
        count = node.get_child_count()
        require(0 <= count <= 480 - self.count, "LIMIT")
        for index in range(count):
            self.visit(node.get_child_at_index(index), path + [index], groups)

    def menu_items(self, parent, path, groups, popup=False):
        # GTK marks collapsed items VISIBLE. Qt's direct popup children
        # carry neither visibility flag until opened. Read descriptions
        # only here; no menu action is needed to obtain the candidate list.
        count = parent.get_child_count()
        require(0 <= count <= (128 if groups else 32) and count + self.count <= 480
                and len(path) < MAX_PATH, "LIMIT")
        self.count += count
        if not groups and len(path) + 2 <= MAX_PATH:
            entries = [pair for pair, *_ in dialog_items(self.session, parent, self.session.menus)]
            if len(entries) <= 16:
                self.dialog_items = entries
        items = []
        for index in range(count):
            node = parent.get_child_at_index(index)
            self.session.owner(node)
            role = role_of(node)
            if role not in ("MENU", "MENU_ITEM", "CHECK_MENU_ITEM", "RADIO_MENU_ITEM"):
                continue
            states = available(node)
            if not popup and (not states.contains(S.VISIBLE) or (not groups and not visible(states))):
                continue
            name = label(node.get_name())
            if not name or PRIVATE.search(name):
                continue
            items.append((unicodedata.normalize("NFC", name), name, role, path + [index], node, states))
        for normalized, name, role, child_path, node, states in items:
            # Neither a position nor a generated ID disambiguates two sibling
            # captions, even when one of them is currently disabled.
            if sum(item[0] == normalized for item in items) != 1:
                continue
            if not groups:
                if role != "MENU" and not (
                        role == "MENU_ITEM" and enabled(states) and not states.contains(S.MODAL)
                        and node.get_child_count() == 1 and sole_action(node, "ShowMenu")):
                    continue
                self.menus.append(name)
                if name not in self.session.menus:
                    continue
            if EXCLUDED.search(name):
                continue
            if not groups and role == "MENU_ITEM":
                child = node.get_child_at_index(0)
                self.session.owner(child)
                require(role_of(child) == "POPUP_MENU" and not available(child).contains(S.MODAL),
                        "WINDOW")
                self.count += 1
                self.popups[name] = (node, child)
                self.menu_items(child, child_path + [0], [name], popup=True)
                continue
            if role == "MENU":
                if not popup and len(groups) < 6 and enabled(states):
                    self.menu_items(node, child_path, groups + [name])
                continue
            if (role != "MENU_ITEM" or node.get_child_count() != 0
                    or "Action" not in node.get_interfaces()):
                continue
            # Disabled commands can acquire their sole action later, e.g.
            # Undo after the first edit. Recheck the action before dispatch.
            if popup:
                require(not states.contains(S.MODAL), "WINDOW")
                if not sole_action(node, "Press"):
                    continue
            elif enabled(states) and click(node) is None:
                continue
            require(len(self.targets) < MAX_CONTROLS, "LIMIT")
            self.targets.append((dict(
                kind="menu", role=role, label=name, groups=groups, path=child_path,
                identifier=identifier_of(node.get_accessible_id() or ""), disabled=not enabled(states),
            ), node))

    def field_label(self, node):
        # Do not infer a label from position or use a second field's value.
        # An absent relation allows normal naming. An ambiguous one does not.
        relations = node.get_relation_set()
        require(len(relations) <= 24, "LIMIT")
        labels = [r for r in relations if r.get_relation_type() == Atspi.RelationType.LABELLED_BY]
        if not labels:
            return ""
        if len(labels) != 1 or labels[0].get_n_targets() != 1:
            return None
        target = labels[0].get_target(0)
        self.session.owner(target)
        if role_of(target) not in ("LABEL", "STATIC"):
            return None
        current = target
        for _ in range(MAX_PATH):
            states = available(current)
            if not visible(states) or states.contains(S.MODAL):
                return None
            current = current.get_parent()
            self.session.owner(current)
            if current == self.window:
                text = text_of(target) if "Text" in target.get_interfaces() else target.get_name()
                return label(text) or None
        return None

    def gtk4_keypad(self):
        # Count even uncallable buttons: a second minus (including its ASCII
        # spelling) must never disappear merely because it lacks a click.
        if (not self.gtk4 or self.session.menus or len(self.key_labels) != 15
                or set(self.key_labels) != set(KEYPAD.values())
                or not available(self.window).contains(S.ACTIVE)):
            return {}
        keys = [(c, n) for c, n in self.targets if c["label"] in KEYPAD]
        if len(keys) != 15 or len({c["role"] for c, _ in keys}) != 1:
            return {}
        root = keys[0][0]["path"][:-1]
        panel = keys[0][1].get_parent()
        self.session.owner(panel)
        if role_of(panel) != "PANEL":
            return {}
        for i, (c, n) in enumerate(keys):
            if (c["role"] not in ("BUTTON", "PUSH_BUTTON") or not c["disabled"]
                    or c.get("groups") or c["path"][:-1] != root
                    or not self.gtk4_click(n, c, panel if i else None)):
                return {}
        for c, _ in keys:
            c["disabled"] = False
        return {c["label"]: (n, panel, c) for c, n in keys}

    def gtk4_steppers(self):
        # GNOME/gtk 4.18.6 gtk/a11y/gtkatspicontext.c:204-211 maps !DISABLED
        # to SENSITIVE without ENABLED. gtkatspiaction.c:194 checks effective
        # sensitivity and visibility. Only a unique sibling pair may opt in.
        if not self.gtk4 or self.session.menus:
            return []
        pair = [(c, n, m) for c, n in self.targets if (m := STEP.fullmatch(c["label"]))]
        if len(pair) != 2:
            return []
        (a, first, up), (b, second, down) = pair
        if (up[1].lower() == down[1].lower() or up[2] != down[2] or not 2 <= len(up[2]) <= 32
                or a["path"][:-1] != b["path"][:-1] or first == second
                or any(c["role"] not in ("BUTTON", "PUSH_BUTTON") or not c["disabled"]
                       or c.get("groups") or not self.gtk4_click(n, c) for c, n, _ in pair)):
            return []
        a["disabled"] = b["disabled"] = False
        return [first, second]

    def gtk4_choices(self):
        # The same GTK 4 exception applies only to one complete row of
        # sibling toggles. A skipped or hidden direct child voids the row.
        if not self.gtk4 or self.session.menus:
            return ()
        row = [(c, n, m[1]) for c, n in self.targets if c["role"] == "TOGGLE_BUTTON"
               and (m := CHOICE.fullmatch(c["label"]))]
        if (not 2 <= len(row) <= 6 or len({suffix for _, _, suffix in row}) != 1
                or sum(c.get("value") is True for c, _, _ in row) != 1):
            return ()
        parent = row[0][1].get_parent()
        self.session.owner(parent)
        root = row[0][0]["path"][:-1]
        labels = [title(c).casefold() for c, _ in self.targets]
        if parent.get_child_count() != len(row):
            return ()
        for index, (c, node, _) in enumerate(row):
            if (c["path"] != [*root, index] or c.get("groups") or not c["disabled"]
                    or type(c.get("value")) is not bool or COMMAND.search(c["label"])
                    or labels.count(c["label"].casefold()) != 1 or node.get_parent() != parent
                    or not self.gtk4_click(node, c)):
                return ()
        for c, _, _ in row:
            c["disabled"] = False
        return (parent, *(n for _, n, _ in row))

    def gtk4_click(self, node, target, reviewed_parent=None):
        path = target["path"]
        caption = target["label"]
        if (not path or role_of(node) != target["role"] or node.get_name() != caption
                or PRIVATE.search(caption) or EXCLUDED.search(caption) or not sole_action(node, "click")):
            return False
        current = node
        for index in reversed(path):
            if not gtk4_interactive(available(current)):
                return False
            if current == node and target["role"] == "TOGGLE_BUTTON":
                states = available(current)
                if (states.contains(S.CHECKED) or states.contains(S.PRESSED)) is not target["value"]:
                    return False
            parent = current.get_parent()
            self.session.owner(parent)
            if (parent.get_child_at_index(index) != current or
                    (parent != self.window and role_of(parent) not in
                     ("PANEL", "GROUPING", "SECTION", "SPLIT_PANE", "FILLER"))):
                return False
            # Within one keypad observation only, the first key has checked
            # the full ancestry. Each sibling must still prove its own edge.
            if reviewed_parent is not None:
                return parent == reviewed_parent
            current = parent
        return (current == self.window and role_of(current) == "FRAME" and gtk4_interactive(available(current))
                and current.get_parent() == self.session.app
                and role_of(self.session.app) == "APPLICATION")

    def gtk4_document(self):
        # A focused, empty editor must mirror its tab or the private file name.
        # Subsequent snapshots must observe the last write on the same objects.
        if (not self.gtk4 or self.session.menus or self.fields != 1 or self.calculation is not None
                or not self.targets
                or any(c["kind"] != "press" or not c["disabled"] for c, _ in self.targets[1:])):
            return None
        c, node = self.targets[0]
        groups = c.get("groups", [])
        draft = self.session.draft
        if self.session.blank in ("file", "python-file", "block-file"):
            if groups:
                return None
            # Some editors hide the entire header while typing. Only accept
            # this exact transition after the one authorized edit. Never grant
            # access to a hidden button or change the pinned editor ancestry.
            if draft and draft[1]:
                if self.caption != "• Untitled.txt" or self.lines or len(self.targets) != 1:
                    return None
            elif self.caption != "Untitled.txt" or self.lines != ["Untitled.txt"]:
                return None
        elif (len(groups) != 1 or not self.caption.startswith(groups[0] + " ")
              or groups[0] not in self.lines or (not c["value"] and self.lines != groups)):
            return None
        if (c["kind"] != "multiline" or c["label"] != "Document" or role_of(node) != "TEXT"
                or c.get("selected") or node.get_name() or node.get_accessible_id()
                or c["value"] != (draft[1] if draft else "")
                or not {"Text", "EditableText"} <= set(node.get_interfaces())):
            return None
        states = available(node)
        if (not gtk4_interactive(states) or states.contains(S.SINGLE_LINE)
                or not all(states.contains(s) for s in (S.EDITABLE, S.MULTI_LINE, S.FOCUSED, S.FOCUSABLE))):
            return None
        chain = [node]
        for index in reversed(c["path"]):
            parent = chain[-1].get_parent()
            self.session.owner(parent)
            containers = ("SCROLL_PANE",) if len(chain) == 1 else ("PANEL", "GROUPING")
            if (parent.get_child_at_index(index) != chain[-1] or not gtk4_interactive(available(parent))
                    or (parent != self.window and role_of(parent) not in containers)):
                return None
            chain.append(parent)
        if (chain[-1] != self.window or role_of(self.window) != "FRAME"
                or not available(self.window).contains(S.ACTIVE)
                or self.window.get_parent() != self.session.app or role_of(self.session.app) != "APPLICATION"):
            return None
        return self.gtk4, chain, c["path"], self.targets[1:]

    def control(self, node, role, states, path, groups):
        raw = node.get_accessible_id() or ""
        identifier = identifier_of(raw)
        caption = node.get_name() or ""
        name = label(caption) or identifier
        interfaces = node.get_interfaces()
        control = dict(role=role, path=path, identifier=identifier, disabled=not enabled(states))
        if groups:
            control["groups"] = groups
        if role in ("TEXT", "ENTRY", "SLIDER", "SPIN_BUTTON"):
            self.fields += 1
            associated = self.field_label(node)
            if self.dialog:
                require(associated, "CONTROL")
            if associated is None:
                return
            require(not PRIVATE.search(" ".join([*groups, caption, raw, associated])), "PROTECTED")
            name = associated or name
        if role in ("TEXT", "ENTRY"):
            if "Text" not in interfaces:
                return
            text, count = contents_of(node)
            if self.dialog:
                control["disabled"] = True
            elif (states.contains(S.READ_ONLY) or not states.contains(S.EDITABLE)
                    or "EditableText" not in interfaces):
                self.add_text(text, True)
                return
            multiline = states.contains(S.MULTI_LINE)
            control["kind"] = "multiline" if multiline else "text"
            if not name or (not associated and name == text):
                name = "Document" if multiline else "Text"
            control["value"] = text
            self.add_text(text)
            if multiline and text and Atspi.Text.get_n_selections(node) == 1:
                selected = selection(node, text, count)
                if selected:
                    control["selected"] = selected
        elif role in ("SLIDER", "SPIN_BUTTON"):
            if "Value" not in interfaces:
                return
            low = Atspi.Value.get_minimum_value(node)
            high = Atspi.Value.get_maximum_value(node)
            value = Atspi.Value.get_current_value(node)
            require(all(map(math.isfinite, (low, high, value))) and low < high
                    and low <= value <= high, "READ")
            if states.contains(S.READ_ONLY):
                self.add_text(str(value), True)
                return
            control.update(kind="range", min=low, max=high, value=str(value))
        else:
            if self.gtk4 and name in KEYPAD:
                self.key_labels.append(KEYPAD[name])
            if "Action" not in interfaces or click(node) is None:
                return
            control["kind"] = BUTTONS[role]
            if role in ("TOGGLE_BUTTON", "CHECK_BOX", "RADIO_BUTTON"):
                # Toggle state is readback only. Even a momentary key can
                # report this role and must still take a parameterless press.
                if not states.contains(S.INDETERMINATE):
                    control["value"] = states.contains(S.CHECKED) or states.contains(S.PRESSED)
                elif role != "TOGGLE_BUTTON":
                    return
        if name:
            require(len(self.targets) < MAX_CONTROLS, "LIMIT")
            control["label"] = name
            self.targets.append((control, node))

    def find(self, target):
        # Compare the complete last observation, including path and value.
        # An index cannot disambiguate two identical captions for the reviewer.
        matches = [(c, n) for c, n in self.targets if c == target]
        require(len(matches) == 1, "CONTROL")
        desc, node = matches[0]
        require(target["disabled"] is False and all(type(i) is int for i in target["path"])
                and type(target.get("value")) is type(desc.get("value")), "CONTROL")
        require(sum(title(c) == title(desc) for c, _ in self.targets) == 1, "CONTROL")
        return node


class Session:
    def __init__(self, process, executable, desktop, menus, selection=False, blank=False, open_dialog=None):
        self.table_dialog = TableDialog(open_dialog) if open_dialog else None
        self.blank = blank
        self.blank_node = None
        self.selection = SelectionText() if selection else None
        self.process = process
        self.executable = executable
        self.python = blank == "python-file"
        self.desktop = desktop
        self.menus = menus
        self.app = self.frame = None
        self.dialog_title = None
        self.draft = None
        self.clock = None

    def clock_matches(self, value, node):
        now = int(time.time())
        # Some labels show launch time until the next minute boundary.
        # Never adopt a new node or start trusting a label after the first view.
        current = any(value == time.strftime("%H:%M:%S", time.localtime(now - offset))
                      for offset in range(3))
        if self.frame is None:
            if current:
                self.clock = (node, value, now)
            return current
        if not self.clock or node != self.clock[0]:
            return False
        _, original, start = self.clock
        return (current or (value == original and 0 <= now - start <= 61)
                or value == time.strftime("%H:%M:00", time.localtime(now)))

    def verify(self):
        require(self.process.poll() is None, "SESSION")
        expected = self.executable
        if self.python:
            expected = os.path.realpath("/usr/bin/python3")
            require(re.fullmatch(r"/usr/bin/python3\.\d{1,2}", expected), "SESSION")
            command = b"".join(os.fsencode(s) + b"\0" for s in ["/usr/bin/python3", *self.process.args])
            with open(f"/proc/{self.process.pid}/cmdline", "rb") as handle:
                require(handle.read(len(command) + 1) == command, "SESSION")
        require(os.readlink(f"/proc/{self.process.pid}/exe") == expected, "SESSION")

    def owner(self, node):
        require(node is not None and node.get_process_id() == self.process.pid, "SESSION")

    def begin(self):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            settle(0.08)
            self.verify()
            if self.app is None:
                count = self.desktop.get_child_count()
                require(0 <= count <= 8, "LIMIT")
                for index in range(count):
                    app = self.desktop.get_child_at_index(index)
                    if app and app.get_process_id() == self.process.pid:
                        self.app = app
                        break
            if self.app is not None and self.app.get_child_count():
                # GTK 4 can still be removing transient layout children
                # after first paint. Wait before inspecting, never skip a
                # missing node or retry a failed ownership check.
                gtk4 = self.app.get_toolkit_name() == "GTK" and (
                    self.app.get_toolkit_version() or "").startswith("4.")
                settle(0.85 if gtk4 else 0.18)
                if self.table_dialog:
                    self.table_dialog.open(self)
                    return Snapshot(self)
                result = Snapshot(self)
                if result.targets or result.lines or result.menus:
                    self.frame = result.window
                    return result
        raise Failure("WINDOW")

    def window(self):
        self.verify()
        self.owner(self.app)
        self.app.clear_cache()
        require(self.app.get_child_count() == 1, "WINDOW")
        window = self.app.get_child_at_index(0)
        self.owner(window)
        require(self.frame is None or self.frame == window, "WINDOW")
        states = available(window)
        require(visible(states) and not states.contains(S.ICONIFIED)
                and not states.contains(S.MODAL), "WINDOW")
        if role_of(window) == "DIALOG":
            title = window.get_name()
            interfaces = window.get_interfaces()
            require(self.app.get_toolkit_name() == "Qt" and role_of(self.app) == "APPLICATION"
                    and window.get_parent() == self.app and enabled(states)
                    and not states.contains(S.TRANSIENT) and not window.get_relation_set()
                    and not self.menus and "Window" not in interfaces and "Component" in interfaces
                    and "Action" in interfaces and Atspi.Action.get_n_actions(window) == 0
                    and title and label(title) == title
                    and (self.frame is None or title == self.dialog_title), "WINDOW")
            rect = Atspi.Component.get_extents(window, Atspi.CoordType.SCREEN)
            require(0 <= rect.x < rect.x + rect.width <= 1280
                    and 0 <= rect.y < rect.y + rect.height <= 800, "WINDOW")
            self.dialog_title = title
        else:
            require(role_of(window) == "FRAME" and self.dialog_title is None, "WINDOW")
        return window

    def act_popup(self, fresh, target, node):
        # Only the unique, reviewed heading may be toggled. Check both
        # objects again after expansion; never dispatch to a hidden leaf.
        name, = target["groups"]
        heading, popup = fresh.popups[name]

        def check_branch(snapshot):
            require(snapshot.window == fresh.window and snapshot.bar == fresh.bar
                    and snapshot.popups.get(name) == (heading, popup)
                    and name in self.menus and snapshot.menus.count(name) == 1, "CONTROL")
            for item in (heading, popup):
                self.owner(item)
                item.clear_cache()
            states = available(heading)
            require(visible(states) and enabled(states) and not states.contains(S.MODAL)
                    and role_of(heading) == "MENU_ITEM" and label(heading.get_name()) == name
                    and sole_action(heading, "ShowMenu") and heading.get_child_count() == 1
                    and heading.get_child_at_index(0) == popup and role_of(popup) == "POPUP_MENU"
                    and self.window() == fresh.window, "CONTROL")
            states = available(popup)
            require(enabled(states) and not states.contains(S.MODAL)
                    and states.contains(S.VISIBLE) == states.contains(S.SHOWING), "WINDOW")
            return visible(states)

        require(not check_branch(fresh), "CONTROL")
        require(Atspi.Action.do_action(heading, 0), "ACTION")
        settle(0.09)
        opened = Snapshot(self)

        # Opening a popup can refresh the enabled flags of its other
        # commands. Keep every other attribute and the complete target.
        def stable(view):
            def sibling(c):
                return (c["kind"] == "menu" and c["groups"] == target["groups"]
                        and c["path"] != target["path"])
            return {**view, "controls": [
                {**c, "disabled": False} if sibling(c) else c for c in view["controls"]
            ]}
        require(check_branch(opened) and stable(opened.view) == stable(fresh.view)
                and opened.find(target) == node, "CONTROL")
        self.owner(node)
        node.clear_cache()
        states = available(node)
        require(visible(states) and enabled(states) and not states.contains(S.MODAL)
                and role_of(node) == "MENU_ITEM" and node.get_child_count() == 0
                and popup.get_child_at_index(target["path"][-1]) == node
                and label(node.get_name()) == target["label"] and sole_action(node, "Press")
                and self.window() == fresh.window, "CONTROL")
        require(Atspi.Action.do_action(node, 0), "ACTION")
        settle(0.09)
        if check_branch(Snapshot(self)):
            require(Atspi.Action.do_action(heading, 0), "ACTION")
            settle(0.09)
            require(not check_branch(Snapshot(self)), "CONTROL")

    def act(self, previous, request):
        target = request["target"]
        require(isinstance(target, dict) and request.keys() <= {"target", "value", "strictView"}
                and request.get("strictView", True) is True, "INPUT")
        old = previous.find(target)
        fresh = Snapshot(self)
        node = fresh.find(target)
        require(node == old and previous.caption == fresh.caption, "CONTROL")
        if self.blank:
            require(request.get("strictView") is True and self.blank_node is not None
                    and node == self.blank_node and target["kind"] == "multiline"
                    and target.get("value") == "" and text_of(node) == "", "CONTROL")
            self.blank_node = None  # One attempted write per disposable display.
        choice = node in fresh.choices[1:]
        if choice or old in previous.choices[1:]:
            require(self.menus is None and previous.choices == fresh.choices
                    and request.get("strictView") is True
                    and target.get("value") is False, "CONTROL")
        key = target["label"] in fresh.keypad
        if key or target["label"] in previous.keypad:
            require(self.menus is None and previous.keypad == fresh.keypad, "CONTROL")
        gtk_button = key or choice or node in fresh.steppers
        if previous.document or fresh.document:
            require(self.menus is None and request.get("strictView") is True
                    and previous.document == fresh.document and node == fresh.targets[0][1], "CONTROL")
        if gtk_button or old in previous.steppers:
            require(previous.gtk4 == fresh.gtk4 and previous.steppers == fresh.steppers, "CONTROL")
        if previous.dialog or fresh.dialog:
            require(previous.dialog and fresh.dialog and target["kind"] == "range", "CONTROL")
        if request.get("strictView") or fresh.dialog or gtk_button:
            require(previous.window == fresh.window and previous.view == fresh.view, "CONTROL")
        self.owner(node)
        states = available(node)
        kind = target["kind"]
        require(gtk_button or fresh.document or enabled(states), "CONTROL")
        if self.table_dialog:
            require(request.get("strictView") is True and self.table_dialog.row is None
                    and self.table_dialog.window(self) == fresh.window
                    and (kind == "press" if self.table_dialog.value else kind in ("text", "multiline")),
                    "CONTROL")
        if kind == "menu":
            require(self.menus and target["groups"][0] in self.menus
                    and fresh.view == previous.view and "value" not in request
                    and role_of(node) == "MENU_ITEM" and node.get_child_count() == 0
                    and label(node.get_name()) == target["label"]
                    and self.window() == previous.window, "CONTROL")
            name = target["groups"][0]
            require(previous.popups.get(name) == fresh.popups.get(name), "CONTROL")
            if name in fresh.popups:
                return self.act_popup(fresh, target, node)
            require(states.contains(S.VISIBLE), "CONTROL")
        else:
            require(visible(states), "CONTROL")
        value = request.get("value")
        if kind in ("text", "multiline"):
            require(isinstance(value, str) and size(value) <= 512, "INPUT")
            require(not self.table_dialog or value.strip(), "INPUT")
            allowed = "\n\r\t" if kind == "multiline" else ""
            require(not any(unicodedata.category(ch) == "Cc" and ch not in allowed
                            for ch in value) and not re.search("[\u202a-\u202e\u2066-\u2069]", value),
                    "INPUT")
            if self.selection:
                require(request.get("strictView") is True and node == self.selection.nodes["body"], "CONTROL")
                return self.selection.write(self, fresh, value)
            require(states.contains(S.EDITABLE) and not states.contains(S.READ_ONLY), "CONTROL")
            if fresh.document:
                require(self.window() == fresh.window and fresh.gtk4_document() == fresh.document
                        and text_of(node) == target["value"], "CONTROL")
            success = Atspi.EditableText.set_text_contents(node, value)
        elif kind == "range":
            require(not states.contains(S.READ_ONLY), "CONTROL")
            require(type(value) in (int, float) and target["min"] <= value <= target["max"],
                    "INPUT")
            success = Atspi.Value.set_current_value(node, value)
        else:
            if kind == "check":
                require(isinstance(value, bool) and value != target["value"], "INPUT")
            else:
                require(kind in ("press", "radio", "menu") and "value" not in request, "INPUT")
            if gtk_button:
                require(self.window() == fresh.window and fresh.gtk4_click(node, target), "CONTROL")
                action = 0
            else:
                action = click(node)
                require(action is not None, "CONTROL")
            success = Atspi.Action.do_action(node, action)
        require(success, "ACTION")
        if self.table_dialog:
            if kind == "press":
                self.table_dialog.row = ()  # Require and pin exactly one independently observed row.
            else:
                self.table_dialog.value = value
            settle(0.25)
            return Snapshot(self)
        if fresh.document:
            # Wait for the header animation before taking a full snapshot.
            # The editor chain must persist, the disabled header must disappear.
            document = (*fresh.document[:-1], []) if self.blank and value else fresh.document
            self.draft = (document, value)
            settle(1.1 if self.blank else 0.42)
            return Snapshot(self)
        # GTK 4 can complete a toggle activation after the click returns.
        settle(0.35 if choice else 0.09)
        if key:
            # The display may change. The entire reviewed keypad may not.
            after = Snapshot(self)
            require(after.window == fresh.window and after.gtk4 == fresh.gtk4
                    and after.keypad == fresh.keypad, "CONTROL")
            return after
        if choice:
            # Only the selected member may change. Even identical labels on
            # replacement objects do not carry a reviewed row's authority.
            after = Snapshot(self)
            expected = {**fresh.view, "controls": [
                {**c, "value": item == node} if item in fresh.choices[1:] else c
                for c, item in fresh.targets
            ]}
            require(after.window == fresh.window and after.gtk4 == fresh.gtk4
                    and after.choices == fresh.choices and after.view == expected, "CONTROL")
            return after

    def serve(self):
        current = self.begin()
        if self.blank:
            fields = [(c, node) for c, node in current.targets if c["kind"] != "press"]
            require(len(fields) == 1, "CONTROL")
            field, self.blank_node = fields[0]
            require(field["kind"] == "multiline" and field["role"] in ("TEXT", "ENTRY")
                    and field.get("value") == "" and not field["disabled"]
                    and not field.get("groups"), "CONTROL")
        if current.document:
            self.draft = (current.document, "")
        bundle = "linux." + re.sub("[^A-Za-z0-9.-]", "-", os.path.basename(self.executable))
        require(len(bundle) <= 255, "BUNDLE")
        reply(bundle=bundle, view=current.view)
        while True:
            line = sys.stdin.buffer.readline(65537)
            if not line:
                return
            require(len(line) <= 65536 and line.endswith(b"\n"), "INPUT")
            request = json.loads(line.decode("utf-8"), object_pairs_hook=object_fields)
            require(isinstance(request, dict), "INPUT")
            if request:
                require("target" in request, "INPUT")
                current = self.act(current, request) or Snapshot(self)
            else:
                settle(0.02)
                current = Snapshot(self)
            reply(view=current.view)


def advertise_bus(root):
    # Some Qt bridges query the X root before their asynchronous D-Bus
    # lookup completes. Advertise only this disposable session's own local
    # socket on its private display, never an address from the caller.
    if not os.path.isfile("/usr/bin/xprop"):
        return
    from gi.repository import Gio
    conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    bus = Gio.DBusProxy.new_sync(conn, Gio.DBusProxyFlags.NONE, None, "org.a11y.Bus",
                                 "/org/a11y/bus", "org.a11y.Bus", None)
    bus.set_default_timeout(1500)
    address = bus.GetAddress()
    display = os.environ["DISPLAY"].split(".")[0][1:]
    socket = "unix:path=" + root + "/at-spi/bus_" + display
    if not re.fullmatch(re.escape(socket) + r"(?:,guid=[0-9a-f]{32})?", address):
        return
    result = subprocess.run(["/usr/bin/xprop", "-root", "-f", "AT_SPI_BUS", "8s",
                             "-set", "AT_SPI_BUS", address], stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
    require(result.returncode == 0, "SESSION")


def blank_args(executable, root, mode):
    if mode in ("file", "block-file", "python-file"):
        path = os.path.join(root, "Untitled.txt")
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        return ["-b", path] if mode == "block-file" else [path]
    require(mode == "new", "INPUT")
    config = os.path.join(root, ".config")
    os.mkdir(config, 0o700)
    os.mkdir(os.path.join(config, os.path.basename(executable)), 0o700)
    return ["--new"]


def run():
    require(sys.platform == "linux" and len(sys.argv) in (3, 4) and os.geteuid() != 0, "INPUT")
    executable, root = sys.argv[1:3]
    selection = sys.argv[3:] == ["--selection-text"]
    option = sys.argv[3] if len(sys.argv) == 4 else None
    blank = {"--blank-document=" + mode: mode for mode in ("file", "new", "block-file", "python-file")}.get(option)
    dialog = None
    if option and option.startswith("--open-dialog="):
        dialog = dialog_scope(option.removeprefix("--open-dialog="))
    if selection or blank or dialog:
        require(root == "/run/any2mcp" and os.path.isfile("/.dockerenv"), "SESSION")
    menus = menu_scope(option) if option is not None and not (selection or blank or dialog) else None
    require(re.fullmatch(r"/usr/bin/[A-Za-z0-9][A-Za-z0-9+._-]{0,119}", executable)
            and os.path.realpath(executable) == executable and os.path.isfile(executable)
            and os.access(executable, os.X_OK) and os.stat(executable).st_uid == 0
            and not os.stat(executable).st_mode & 0o6022, "BUNDLE")
    require(os.path.isabs(root) and os.path.realpath(root) == root and os.path.isdir(root)
            and os.stat(root).st_uid == os.geteuid() and not os.stat(root).st_mode & 0o077
            and all(os.getenv(key) == root for key in ("HOME", "TMPDIR", "XDG_RUNTIME_DIR"))
            and re.fullmatch(r":\d+(?:\.\d+)?", os.getenv("DISPLAY", ""))
            and os.getenv("XAUTHORITY") and os.getenv("DBUS_SESSION_BUS_ADDRESS", "").startswith("unix:")
            and not os.getenv("AT_SPI_BUS_ADDRESS"), "SESSION")
    os.umask(0o077)
    global Atspi, GLib, S
    import gi
    gi.require_version("Atspi", "2.0")
    if selection:
        gi.require_version("Gtk", "3.0")
    from gi.repository import Atspi, GLib
    S = Atspi.StateType
    Atspi.set_timeout(1000, 2000)
    require(Atspi.init() == 0, "SESSION")
    desktop = Atspi.get_desktop(0)
    require(desktop is not None and desktop.get_child_count() == 0, "SESSION")
    advertise_bus(root)
    # A private bus has no desktop session manager to enable Qt's bridge.
    env = dict(os.environ, NO_AT_BRIDGE="0", GDK_BACKEND="x11", GSETTINGS_BACKEND="memory",
               QT_LINUX_ACCESSIBILITY_ALWAYS_ON="1")
    args = blank_args(executable, root, blank) if blank else []
    process = subprocess.Popen([executable, *args], env=env, cwd=root, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        Session(process, executable, desktop, menus, selection, blank, dialog).serve()
    finally:
        # Never signal a process looked up via metadata or an accessibility node.
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def stop(_signal, _frame):
    raise SystemExit(1)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    try:
        run()
    except Failure as exc:
        reply(error="DESKTOP_" + str(exc))
    except (ValueError, UnicodeError):
        reply(error="DESKTOP_INPUT")
    except Exception:
        reply(error="DESKTOP_SESSION")
