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


def text_of(node):
    count = Atspi.Text.get_character_count(node)
    require(0 <= count <= 4096, "LIMIT")
    text = Atspi.Text.get_text(node, 0, count) if count else ""
    require(text is not None and len(text) == count and "\0" not in text, "READ")
    require(size(text) <= 4096, "LIMIT")
    return text


def click(node):
    # Select a single semantic action, never an arbitrary action index.
    count = Atspi.Action.get_n_actions(node)
    require(0 <= count <= 12, "LIMIT")
    actions = [i for i in range(count) if Atspi.Action.get_action_name(node, i) in
               ("click", "press", "toggle", "activate")]
    return actions[0] if len(actions) == 1 else None


# A toggle button may be momentary. Offer one press without promising a
# persistent boolean value. Only CHECK_BOX is a boolean setter.
BUTTONS = {"PUSH_BUTTON": "press", "TOGGLE_BUTTON": "press",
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


class Snapshot:
    def __init__(self, session):
        self.session = session
        self.count = self.length = 0
        self.targets = []
        self.lines = []
        self.menus = []
        self.bar = None
        self.window = session.window()
        self.caption = self.window.get_name() or ""
        require(size(self.caption) <= 240, "LIMIT")
        self.visit(self.window, [], [])
        if self.bar is not None:
            self.menu_items(*self.bar, [])
        self.view = dict(title=self.caption, controls=[c for c, _ in self.targets], lines=self.lines)
        if session.menus is not None:
            self.view["menus"] = self.menus

    def add_text(self, text, line=False):
        self.length += len(text.encode("utf-8"))
        require(self.length <= 16384, "LIMIT")
        if line and text.strip():
            require(len(self.lines) < 180, "LIMIT")
            self.lines.append(text)

    def visit(self, node, path, groups):
        self.count += 1
        require(self.count <= 480 and len(path) <= 18, "LIMIT")
        self.session.owner(node)
        role = role_of(node)
        if role == "MENU_BAR":
            if self.session.menus is not None and visible(available(node)):
                require(self.bar is None, "WINDOW")
                self.bar = (node, path)
            return
        if role in SKIP:
            return
        states = available(node)
        if not visible(states):
            return
        require(role != "PASSWORD_TEXT", "PROTECTED")
        require(role not in POPUPS and not states.contains(S.MODAL), "WINDOW")
        require(role != "FRAME" or not path, "WINDOW")
        # GTK can embed a chooser inside the sole application frame. Never
        # treat a separate window, dialog or modal as an inline control.
        if role == "COLOR_CHOOSER":
            require(path and "Window" not in node.get_interfaces(), "WINDOW")

        # An edit bar may represent expressions or commands. Observe its
        # displayed text only, even if the toolkit also offers EditableText.
        if role in ("LABEL", "STATIC", "STATUS_BAR", "EDITBAR"):
            if role == "EDITBAR":
                require(not PRIVATE.search(node.get_name() or ""), "PROTECTED")
            if "Text" in node.get_interfaces():
                self.add_text(text_of(node), True)
            else:
                self.add_text(node.get_name() or "", True)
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

    def menu_items(self, parent, path, groups):
        # GTK exposes a collapsed branch as VISIBLE but not SHOWING. Never
        # click an ancestor to discover children or change keyboard focus.
        count = parent.get_child_count()
        require(0 <= count <= (128 if groups else 32) and count + self.count <= 480
                and len(path) < 18, "LIMIT")
        self.count += count
        items = []
        for index in range(count):
            node = parent.get_child_at_index(index)
            self.session.owner(node)
            role = role_of(node)
            if role not in ("MENU", "MENU_ITEM", "CHECK_MENU_ITEM", "RADIO_MENU_ITEM"):
                continue
            states = available(node)
            if not states.contains(S.VISIBLE) or (not groups and not visible(states)):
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
                if role != "MENU":
                    continue
                self.menus.append(name)
                if name not in self.session.menus:
                    continue
            if EXCLUDED.search(name):
                continue
            if role == "MENU":
                if len(groups) < 6 and enabled(states):
                    self.menu_items(node, child_path, groups + [name])
                continue
            if (role != "MENU_ITEM" or node.get_child_count() != 0
                    or "Action" not in node.get_interfaces()):
                continue
            # Disabled commands can acquire their sole action later, e.g.
            # Undo after the first edit. Recheck the action before dispatch.
            if enabled(states) and click(node) is None:
                continue
            require(len(self.targets) < 64, "LIMIT")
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
        for _ in range(18):
            states = available(current)
            if not visible(states) or states.contains(S.MODAL):
                return None
            current = current.get_parent()
            self.session.owner(current)
            if current == self.window:
                text = text_of(target) if "Text" in target.get_interfaces() else target.get_name()
                return label(text) or None
        return None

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
            associated = self.field_label(node)
            if associated is None:
                return
            require(not PRIVATE.search(" ".join([*groups, caption, raw, associated])), "PROTECTED")
            name = associated or name
        if role in ("TEXT", "ENTRY"):
            if "Text" not in interfaces:
                return
            text = text_of(node)
            if not states.contains(S.EDITABLE) or "EditableText" not in interfaces:
                self.add_text(text, True)
                return
            multiline = states.contains(S.MULTI_LINE)
            control["kind"] = "multiline" if multiline else "text"
            if not name or (not associated and name == text):
                name = "Document" if multiline else "Text"
            control["value"] = text
            self.add_text(text)
            if multiline and text and Atspi.Text.get_n_selections(node) == 1:
                region = Atspi.Text.get_selection(node, 0)
                if region and 0 <= region.start_offset < region.end_offset <= len(text):
                    start, end = region.start_offset, region.end_offset
                    selected = text[start:end]
                    if Atspi.Text.get_text(node, start, end) == selected:
                        control["selected"] = selected
        elif role in ("SLIDER", "SPIN_BUTTON"):
            if "Value" not in interfaces:
                return
            low = Atspi.Value.get_minimum_value(node)
            high = Atspi.Value.get_maximum_value(node)
            value = Atspi.Value.get_current_value(node)
            require(all(map(math.isfinite, (low, high, value))) and low < high
                    and low <= value <= high, "READ")
            control.update(kind="range", min=low, max=high, value=str(value))
        else:
            if "Action" not in interfaces or click(node) is None:
                return
            control["kind"] = BUTTONS[role]
            if control["kind"] != "press":
                if states.contains(S.INDETERMINATE):
                    return
                control["value"] = states.contains(S.CHECKED) or states.contains(S.PRESSED)
        if name:
            require(len(self.targets) < 64, "LIMIT")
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
    def __init__(self, process, executable, desktop, menus):
        self.process = process
        self.executable = executable
        self.desktop = desktop
        self.menus = menus
        self.app = self.frame = None

    def verify(self):
        require(self.process.poll() is None, "SESSION")
        require(os.readlink(f"/proc/{self.process.pid}/exe") == self.executable, "SESSION")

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
                settle(0.18)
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
        require(role_of(window) == "FRAME" and visible(states)
                and not states.contains(S.ICONIFIED) and not states.contains(S.MODAL), "WINDOW")
        return window

    def act(self, previous, request):
        target = request["target"]
        require(isinstance(target, dict) and request.keys() <= {"target", "value"}, "INPUT")
        old = previous.find(target)
        fresh = Snapshot(self)
        node = fresh.find(target)
        require(node == old and previous.caption == fresh.caption, "CONTROL")
        self.owner(node)
        states = available(node)
        kind = target["kind"]
        require(enabled(states), "CONTROL")
        if kind == "menu":
            require(self.menus and target["groups"][0] in self.menus
                    and fresh.view == previous.view and states.contains(S.VISIBLE)
                    and role_of(node) == "MENU_ITEM" and node.get_child_count() == 0
                    and label(node.get_name()) == target["label"]
                    and self.window() == previous.window, "CONTROL")
        else:
            require(visible(states), "CONTROL")
        value = request.get("value")
        if kind in ("text", "multiline"):
            require(isinstance(value, str) and size(value) <= 512, "INPUT")
            allowed = "\n\r\t" if kind == "multiline" else ""
            require(not any(unicodedata.category(ch) == "Cc" and ch not in allowed
                            for ch in value) and not re.search("[\u202a-\u202e\u2066-\u2069]", value),
                    "INPUT")
            require(states.contains(S.EDITABLE), "CONTROL")
            success = Atspi.EditableText.set_text_contents(node, value)
        elif kind == "range":
            require(type(value) in (int, float) and target["min"] <= value <= target["max"],
                    "INPUT")
            success = Atspi.Value.set_current_value(node, value)
        else:
            if kind == "check":
                require(isinstance(value, bool) and value != target["value"], "INPUT")
            else:
                require(kind in ("press", "radio", "menu") and "value" not in request, "INPUT")
            action = click(node)
            require(action is not None, "CONTROL")
            success = Atspi.Action.do_action(node, action)
        require(success, "ACTION")
        settle(0.09)

    def serve(self):
        current = self.begin()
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
                self.act(current, request)
            else:
                settle(0.02)
            current = Snapshot(self)
            reply(view=current.view)


def run():
    require(sys.platform == "linux" and len(sys.argv) in (3, 4) and os.geteuid() != 0, "INPUT")
    executable, root = sys.argv[1:3]
    menus = menu_scope(sys.argv[3]) if len(sys.argv) == 4 else None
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
    from gi.repository import Atspi, GLib
    S = Atspi.StateType
    Atspi.set_timeout(1000, 2000)
    require(Atspi.init() == 0, "SESSION")
    desktop = Atspi.get_desktop(0)
    require(desktop is not None and desktop.get_child_count() == 0, "SESSION")
    env = dict(os.environ, NO_AT_BRIDGE="0", GDK_BACKEND="x11", GSETTINGS_BACKEND="memory")
    process = subprocess.Popen([executable], env=env, cwd=root, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        Session(process, executable, desktop, menus).serve()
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
