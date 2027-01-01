"""Exercise the real bridge predicates without importing GI or opening a display."""

import importlib.util
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
from unittest.mock import Mock, mock_open, patch

spec = importlib.util.spec_from_file_location(
    "bridge", Path(__file__).resolve().parents[1] / "runtime/linux/Session.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
entry_spec = importlib.util.spec_from_file_location(
    "entry", Path(bridge.__file__).with_name("Inspect.py"))
entry = importlib.util.module_from_spec(entry_spec)
entry_spec.loader.exec_module(entry)
S = bridge.S = Mock()
bridge.settle = lambda seconds: None


def node(role, name="", *children, actions=(), hidden=False):
    flags = {S.ENABLED, S.SENSITIVE}
    if not hidden:
        flags.update((S.VISIBLE, S.SHOWING))
    return NS(flags=flags, actions=actions, get_process_id=lambda: 7, clear_cache=lambda: None,
              get_role=lambda: NS(value_name="ATSPI_ROLE_" + role), get_name=lambda: name,
              get_child_count=children.__len__, get_child_at_index=children.__getitem__,
              get_interfaces=lambda: {"Component", "Action"}, get_accessible_id=lambda: "",
              get_state_set=lambda: NS(contains=flags.__contains__))


class EntryTests(unittest.TestCase):
    def test_dialog_scope_is_an_exact_isolated_pair(self):
        parse = bridge.dialog_scope
        self.assertEqual(parse('["Tools","Parse…"]'), ["Tools", "Parse…"])
        for raw in ['[]', '["Tools",1]', '["Tools","Save..."]', '["Tools","Parse"]',
                    '["File","Parse..."]', '["Tools","Token…"]', '["Tools","A…B..."]',
                    '["Tools","Parse...","Add"]', '["Tools","Parse... "]']:
            with self.assertRaisesRegex(bridge.Failure, "INPUT"):
                parse(raw)
        option = '--open-dialog=["Tools","Parse..."]'
        for root, args, code in [("/tmp", [option], "SESSION"), ("/run/any2mcp", [option], "SESSION"),
                                 ("/run/any2mcp", [option, "--selection-text"], "INPUT")]:
            with patch.object(bridge.sys, "argv", ["session", "/usr/bin/example", root, *args]), \
                    patch.object(bridge.sys, "platform", "linux"), \
                    patch.object(bridge.os, "geteuid", return_value=7), \
                    patch.object(bridge.os.path, "isfile", return_value=False), \
                    self.assertRaisesRegex(bridge.Failure, code):
                bridge.run()

    def test_blank_start_never_reuses_a_file_or_configuration(self):
        with TemporaryDirectory() as root:
            create = lambda mode: bridge.blank_args("/usr/bin/editor", root, mode)
            path = Path(root) / "Untitled.txt"
            self.assertEqual(create("file"), [str(path)])
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(path.read_bytes(), b"")
            path.write_bytes(b"existing")
            self.assertEqual(create("new"), ["--new"])
            self.assertEqual(list((Path(root) / ".config/editor").iterdir()), [])
            for mode in ("file", "new", "python-file", "block-file"):
                with self.assertRaises(FileExistsError):
                    create(mode)
            self.assertEqual(path.read_bytes(), b"existing")
            with self.assertRaisesRegex(bridge.Failure, "INPUT"):
                create("--arbitrary")

    def test_blocking_flag_never_forwards_other_launcher_arguments(self):
        prefix = "[Desktop Entry]\nType=Application\nName=Example\nExec="
        path = "/usr/bin/demo"
        self.assertIsNone(entry.desktop_entry(prefix + "demo -b %U", path))
        self.assertEqual(entry.desktop_entry(prefix + "demo -b %U", path, block=True), "Example")
        for cmd in ("other -b %U", "demo -b", "demo -b %U --extra", "demo -b file"):
            self.assertIsNone(entry.desktop_entry(prefix + cmd, path, block=True))
        with TemporaryDirectory() as root:
            self.assertEqual(bridge.blank_args(path, root, "block-file"),
                             ["-b", str(Path(root) / "Untitled.txt")])

    def test_script_requires_isolated_file_mode_and_a_pinned_native_interpreter(self):
        script, binary = b"#! /usr/bin/python3\n", b"\x7fELF" + bytes(64)
        python = "/usr/bin/python3.13"
        with patch.object(entry, "snapshot") as read, patch.object(entry.os.path, "realpath", return_value=python):
            read.side_effect = [script, binary]
            info = entry.executable_info("/usr/bin/demo", True)
            self.assertEqual(info["launch"], {"python": python, "digest": entry.hashlib.sha256(binary).hexdigest()})
            for data, draft in [(script, False), (b"#!/usr/bin/python3 -O\n", True),
                                (b"#!/usr/bin/env python3\n", True), (b"#!/bin/sh\n", True)]:
                read.side_effect = [data]
                with self.assertRaises(ValueError):
                    entry.executable_info("/usr/bin/demo", draft)
            read.side_effect = [script, script]
            with self.assertRaises(ValueError):
                entry.executable_info("/usr/bin/demo", True)

    def test_python_process_requires_the_exact_command_and_executable(self):
        program = "/usr/bin/demo"
        process = NS(pid=7, args=[program, "/run/any2mcp/Untitled.txt"], poll=lambda: None)
        session = bridge.Session(process, program, None, None, blank="python-file")
        command = b"/usr/bin/python3\0/usr/bin/demo\0/run/any2mcp/Untitled.txt\0"
        python = "/usr/bin/python3.13"
        with patch.object(bridge.os.path, "realpath", return_value=python), \
                patch.object(bridge.os, "readlink", return_value=python) as image:
            with patch("builtins.open", mock_open(read_data=command)):
                session.verify()
            for bad in (command.replace(b"demo", b"else"), command + b"extra\0", command[:-1]):
                with patch("builtins.open", mock_open(read_data=bad)), self.assertRaisesRegex(bridge.Failure, "SESSION"):
                    session.verify()
            image.return_value = "/usr/bin/other"
            with patch("builtins.open", mock_open(read_data=command)), self.assertRaisesRegex(bridge.Failure, "SESSION"):
                session.verify()

    def test_title_placeholder_is_only_registration_metadata(self):
        def name(command):
            return entry.desktop_entry("[Desktop Entry]\nType=Application\nName=Example\nExec=" +
                                       command, "/usr/bin/demo")
        for command in ("demo", "/usr/bin/demo %F", "demo --qwindowtitle %c"):
            self.assertEqual(name(command), "Example")
        for command in ("other --qwindowtitle %c", "demo --qwindowtitle literal",
                        "demo --qwindowtitle %u", "demo --qwindowtitle %c --other",
                        "demo --other %c", "demo --qwindowtitle %c\nTerminal=true"):
            self.assertIsNone(name(command))


class SessionTests(unittest.TestCase):
    def setUp(self):
        bridge.Atspi = Mock()
        self.action = bridge.Atspi.Action
        self.action.get_n_actions.side_effect = lambda n: len(n.actions)
        self.action.get_action_name.side_effect = lambda n, i: n.actions[i]
        self.session = bridge.Session(NS(pid=7), None, None, {"Edit"})

    def table_dialog(self, menus=None):
        def part(role, name="", *children, actions=()):
            n = node(role, name, actions=actions)
            n.get_description = lambda: ""
            n.children = list(children)
            n.get_child_count = n.children.__len__
            n.get_child_at_index = n.children.__getitem__
            for c in children:
                c.get_parent = lambda: n
            return n

        click = ("click",)
        leaf = part("MENU_ITEM", "Parse...", actions=click)
        leaf.flags.remove(S.SHOWING)
        heading = part("MENU", "Tools", leaf, actions=click)
        table = part("TABLE", "", *(part("TABLE_COLUMN_HEADER", h) for h in ("Icon", "Result")))
        table.get_interfaces = lambda: {"Table"}
        cell = part("TABLE_CELL", "observed")
        cell.value = "observed"
        cell.get_interfaces = lambda: {"Text"}
        row = [part("TABLE_CELL"), cell]
        for c in row:
            c.get_parent = lambda: table
        frame = part("FRAME", "Sheet", part("MENU_BAR", "", heading), table)
        frame.flags.add(S.ACTIVE)
        field = part("TEXT")
        field.value = ""
        field.flags.update((S.EDITABLE, S.MULTI_LINE))
        field.get_interfaces = lambda: {"Text", "EditableText"}
        field.get_relation_set = lambda: []
        check = part("CHECK_BOX", "Option")
        add = part("BUTTON", "Append", actions=click)
        dialog = part("DIALOG", "Input", check, field, add, part("BUTTON", "Close", actions=click))
        dialog.flags.add(S.ACTIVE)
        app = part("APPLICATION", "", frame)
        app.get_toolkit_name = lambda: "gtk"
        dialog.get_parent = lambda: app
        pair = ["Tools", "Parse..."] if menus is None else None
        self.session = bridge.Session(NS(pid=7), None, part("DESKTOP", "", app), menus, open_dialog=pair)
        self.session.verify = lambda: None
        self.session.app = app

        def dispatch(target, index):
            self.assertEqual(index, 0)
            if target is heading:
                leaf.flags.add(S.SHOWING)
            elif target is leaf:
                leaf.flags.remove(S.SHOWING)
                app.children.append(dialog)
                frame.flags.remove(S.ACTIVE)
            else:
                self.assertIs(target, add)
                table.children.extend(row)
            return True

        self.action.do_action.side_effect = dispatch
        api = bridge.Atspi
        api.Table.get_n_columns.return_value = 2
        api.Table.get_n_rows.side_effect = lambda n: len(n.children) // 2 - 1
        api.Table.get_column_header.side_effect = lambda n, i: n.children[i]
        api.Table.get_accessible_at.side_effect = lambda n, r, i: n.children[2 + i]
        api.Text.get_character_count.side_effect = lambda n: len(n.value)
        api.Text.get_text.side_effect = lambda n, a, b: n.value[a:b]
        api.EditableText.set_text_contents.side_effect = lambda n, v: setattr(n, "value", v) or True
        return NS(app=app, frame=frame, heading=heading, leaf=leaf, table=table, row=row, dialog=dialog,
                  field=field, check=check, add=add, cell=cell)

    def test_gtk_dialog_discovery_is_scoped_read_only_and_bounded(self):
        tree = self.table_dialog(frozenset())
        read = lambda: bridge.Snapshot(self.session).view
        self.assertNotIn("dialogItems", read())
        self.session.menus = {"Tools"}
        self.assertEqual(read()["dialogItems"], [["Tools", "Parse..."]])
        self.assertEqual(read()["controls"], [])
        for i in range(16):
            item = node("MENU_ITEM", f"Inspect {i}…", actions=("click",))
            item.get_parent = lambda: tree.heading
            item.flags.remove(S.SHOWING)
            tree.heading.children.append(item)
        self.assertNotIn("dialogItems", read())
        self.action.do_action.assert_not_called()

    def test_gtk_dialog_checks_menu_and_empty_table_before_activation(self):
        for change in [
            lambda t: t.leaf.flags.remove(S.ENABLED),
            lambda t: t.heading.children.append(t.leaf),
            lambda t: setattr(t.heading, "actions", ("click", "activate")),
            lambda t: setattr(t.leaf, "get_process_id", lambda: 8),
            lambda t: t.table.children.extend(t.row),
            lambda t: t.frame.children.append(t.table),
        ]:
            change(self.table_dialog())
            with self.assertRaises(bridge.Failure):
                self.session.begin()
        self.action.do_action.assert_not_called()
        tree = self.table_dialog()
        self.action.do_action.side_effect = lambda n, i: True  # leaf never appears
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.begin()
        self.action.do_action.assert_called_once_with(tree.heading, 0)

    def test_gtk_dialog_pins_the_owners_objects_checks_and_titles(self):
        for change in [
            lambda t: t.app.children.append(t.dialog),
            lambda t: setattr(t.dialog, "get_process_id", lambda: 8),
            lambda t: setattr(t.dialog, "get_name", lambda: "Replaced"),
            lambda t: setattr(t.table.children[0], "get_name", lambda: "Changed"),
            lambda t: setattr(t.field, "get_role", node("PASSWORD_TEXT").get_role),
            lambda t: t.dialog.children.append(t.field),
            lambda t: t.check.flags.add(S.CHECKED),
            lambda t: t.add.flags.remove(S.SENSITIVE),
            lambda t: t.dialog.children.__setitem__(2, NS(**vars(t.add), replacement=True)),
        ]:
            tree = self.table_dialog()
            before = self.session.begin()
            change(tree)
            with self.assertRaises(bridge.Failure):
                self.session.act(before, dict(target=before.targets[0][0], value="draft", strictView=True))
        bridge.Atspi.EditableText.set_text_contents.assert_not_called()

    def test_gtk_dialog_permits_only_one_verified_edit_then_one_observed_row(self):
        tree = self.table_dialog()
        before = self.session.begin()
        self.assertEqual(before.view["dialog"], dict(
            frame="Sheet", menuPath=[0, 0, 0], tablePath=[1], columns=["Icon", "Result"],
            checks=[dict(path=[0], label="Option", checked=False)]))
        field, button = before.view["controls"]
        write = dict(target=field, value="draft", strictView=True)
        press = dict(target=button, strictView=True)
        for bad in [press, dict(write, value=" "), dict(target=field, value="draft")]:
            with self.assertRaises(bridge.Failure):
                self.session.act(before, bad)
        edited = self.session.act(before, write)
        self.assertEqual(edited.view["lines"], [])
        with self.assertRaises(bridge.Failure):
            self.session.act(edited, dict(write, target=edited.targets[0][0]))
        appended = self.session.act(edited, press)
        self.assertEqual(appended.view["lines"], ["", "observed"])
        self.assertEqual(bridge.Snapshot(self.session).view, appended.view)
        with self.assertRaises(bridge.Failure):
            self.session.act(appended, press)
        self.assertEqual(self.action.do_action.call_count, 3)
        tree.cell.value = "other"
        with self.assertRaisesRegex(bridge.Failure, "READ"):
            bridge.Snapshot(self.session)

    def test_gtk_dialog_rejects_acknowledgements_without_matching_readback(self):
        for bad in ("no write", "early row", "no row", "extra row", "false cell", "lost field"):
            t = self.table_dialog()
            before = self.session.begin()
            field, button = before.view["controls"]

            def write(n, value):
                if bad != "no write":
                    n.value = value
                if bad == "early row":
                    t.table.children.extend(t.row)
                return True

            bridge.Atspi.EditableText.set_text_contents.side_effect = write
            request = dict(target=field, value="draft", strictView=True)
            if bad in ("no write", "early row"):
                with self.assertRaises(bridge.Failure):
                    self.session.act(before, request)
                continue
            edited = self.session.act(before, request)
            if bad == "no row":
                t.row.clear()
            if bad == "extra row":
                t.row.extend(t.row)
            if bad == "false cell":
                t.cell.value = "different"
            if bad == "lost field":
                t.field.value = ""
            with self.assertRaises(bridge.Failure):
                self.session.act(edited, dict(target=button, strictView=True))

    def test_clock_tracks_wall_time_on_one_inert_leaf(self):
        self.session.menus = None
        status = node("LABEL", "12:34:16")
        status.get_description = lambda: ""
        status.get_accessible_id = lambda: "Status.Label"
        status.flags.add(S.READ_ONLY)
        frame = node("FRAME", "Blank", status)
        self.session.window = lambda: frame
        def candidates():
            return bridge.Snapshot(self.session).clocks
        self.assertEqual(len(candidates()), 1)
        for flag in (S.FOCUSABLE, S.EDITABLE):
            status.flags.add(flag)
            self.assertEqual(candidates(), [])
            status.flags.remove(flag)
        status.actions = ("Press",)
        self.assertEqual(candidates(), [])
        status.actions = ()
        status.flags.remove(S.READ_ONLY)
        self.assertEqual(candidates(), [])
        stamp = lambda n: bridge.time.strftime("%H:%M:%S", bridge.time.localtime(n))
        matches = self.session.clock_matches
        with patch.object(bridge.time, "time", return_value=5000) as now:
            self.assertFalse(matches(stamp(2000), status))
            self.assertTrue(matches(stamp(4999), status))
            self.session.frame = frame
            self.assertFalse(matches(stamp(4999), node("LABEL")))
            now.return_value += 10
            self.assertTrue(matches(stamp(4999), status))
            self.assertFalse(matches(stamp(5023), status))
            now.return_value += 80
            self.assertFalse(matches(stamp(4999), status))
            self.assertTrue(matches(stamp(5090), status))

    def selection_editor(self, enabled=True, count=1):
        bodies = [node("DRAWING_AREA") for _ in range(count)]
        for body in bodies:
            body.flags.update((S.FOCUSABLE, S.FOCUSED))
            body.get_description = lambda: ""
            body.get_interfaces = lambda: {"Component"}
        select = node("MENU_ITEM", "Select All", actions=("click",))
        menu = node("MENU_BAR", "", node("MENU", "Edit", select))
        buttons = [node("BUTTON", n, actions=("click",)) for n in ("Undo", "Redo", "Cut", "Copy", "Paste")]
        for b in buttons[:-1]:
            b.flags.remove(S.ENABLED)
        toolbar = node("TOOL_BAR")
        toolbar.get_child_count = buttons.__len__
        toolbar.get_child_at_index = buttons.__getitem__
        frame = node("FRAME", "Blank", menu, toolbar, *bodies)
        frame.flags.add(S.ACTIVE)
        self.session = bridge.Session(NS(pid=7), None, None, None, selection=enabled)
        self.session.app = NS(get_toolkit_name=lambda: "gtk")
        self.session.window = lambda: frame
        return bodies[0], buttons

    def test_selection_text_requires_an_explicit_single_blank_editor(self):
        self.selection_editor(enabled=False)
        self.assertEqual(bridge.Snapshot(self.session).targets, [])
        self.selection_editor(count=2)
        with self.assertRaisesRegex(bridge.Failure, "SELECTION"):
            bridge.Snapshot(self.session)
        for change in (
            lambda body, buttons: body.flags.remove(S.FOCUSED),
            lambda body, buttons: body.flags.add(S.EDITABLE),
            lambda body, buttons: setattr(body, "get_interfaces", lambda: {"Component", "EditableText"}),
            lambda body, buttons: buttons[0].flags.add(S.ENABLED),
            lambda body, buttons: buttons.append(buttons[-1]),
            lambda body, buttons: setattr(buttons[-1], "actions", ("click", "focus")),
        ):
            body, buttons = self.selection_editor()
            change(body, buttons)
            with self.assertRaisesRegex(bridge.Failure, "SELECTION"):
                bridge.Snapshot(self.session)
        self.action.do_action.assert_not_called()

    def test_selection_text_rejects_changed_paths_or_replacement_nodes(self):
        for move in (True, False):
            _, buttons = self.selection_editor()
            bridge.Snapshot(self.session)
            if move:
                buttons.reverse()
            else:
                buttons[-1] = node("BUTTON", "Paste", actions=("click",))
            with self.assertRaisesRegex(bridge.Failure, "SELECTION"):
                bridge.Snapshot(self.session)

    def test_selection_text_requires_strict_view_and_matching_readbacks(self):
        body, buttons = self.selection_editor()
        before = bridge.Snapshot(self.session)
        [(target, _)] = before.targets
        self.assertNotIn("value", target)
        self.assertEqual(target["selection"]["paste"], [1, 4])
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, {"target": target, "value": "unapproved"})
        self.action.do_action.assert_not_called()
        for i in (0, 2, 3):
            buttons[i].flags.add(S.ENABLED)
        body.flags.remove(S.FOCUSED)
        proof = self.session.selection
        proof.stage, proof.primary, proof.clip = "verified", Mock(), Mock()
        proof.primary.wait_for_text.return_value = proof.clip.wait_for_text.return_value = "事项 1"
        self.assertEqual(bridge.Snapshot(self.session).targets[0][0]["value"], "事项 1")
        proof.clip.wait_for_text.return_value = "事项 2"
        with self.assertRaisesRegex(bridge.Failure, "READ"):
            bridge.Snapshot(self.session)

    def test_inline_requires_an_inert_contained_qt_child(self):
        self.session.app = NS(get_toolkit_name=lambda: "Qt")
        self.session.window = lambda: frame
        frame, panel, child = node("FRAME"), node("PANEL"), node("DIALOG")
        child.get_parent = lambda: panel
        frame.rect = NS(x=0, y=0, width=80, height=80)
        panel.rect = NS(x=10, y=10, width=80, height=50)
        child.rect = NS(x=20, y=20, width=20, height=20)
        bridge.Atspi.Component.get_extents.side_effect = lambda n, coord: n.rect
        inline = bridge.Snapshot(self.session).inline
        self.assertTrue(inline(child, [0, 0]))
        self.assertFalse(inline(child, [0]))
        for state in [S.MODAL, S.ACTIVE, S.FOCUSABLE, S.RESIZABLE, S.TRANSIENT]:
            child.flags.add(state)
            self.assertFalse(inline(child, [0, 0]))
            child.flags.remove(state)
        for x in [9, 61]:  # outside the panel, then outside the frame only
            child.rect.x = x
            self.assertFalse(inline(child, [0, 0]))
        child.rect.x = 20
        child.actions = ("Press",)
        self.assertFalse(inline(child, [0, 0]))
        child.actions = ()
        child.get_interfaces = lambda: {"Action", "Component", "Window"}
        self.assertFalse(inline(child, [0, 0]))

    def dialog(self, *extra):
        # A standalone application, an inert layout and two labelled fields.
        spin, result = node("SPIN_BUTTON", "Size"), node("TEXT", "Result")
        spin.get_interfaces = lambda: {"Component", "Value"}
        result.get_interfaces = lambda: {"Component", "Text", "EditableText"}
        result.flags.add(S.EDITABLE)
        children = [spin, result, node("LABEL", "Size"), node("LABEL", "Result"), *extra]
        panel = node("FILLER", "", *children)
        root = node("DIALOG", "Preview settings", panel)
        app = node("APPLICATION", "", root)
        app.get_toolkit_name = lambda: "Qt"
        root.get_parent = lambda: app
        root.get_relation_set = lambda: []
        panel.get_parent = lambda: root
        for child in children:
            child.get_parent = lambda: panel
        for field, caption in zip((spin, result), children[2:]):
            relation = NS(get_relation_type=lambda: bridge.Atspi.RelationType.LABELLED_BY,
                          get_n_targets=lambda: 1, get_target=lambda i, c=caption: c)
            field.get_relation_set = lambda r=relation: [r]
        self.session = bridge.Session(NS(pid=7), None, None, frozenset())
        self.session.verify = lambda: None  # no OS process in this test
        self.session.app = app
        api = bridge.Atspi
        api.Component.get_extents.return_value = NS(x=10, y=10, width=240, height=120)
        api.Value.get_minimum_value.return_value = 0.0
        api.Value.get_maximum_value.return_value = 100.0
        api.Value.get_current_value.return_value = 30.0
        api.Text.get_character_count.return_value = 2
        api.Text.get_text.return_value = "30"
        return app, root, panel, spin

    def test_standalone_dialog_only_offers_bounded_inputs_and_readback(self):
        self.dialog(node("BUTTON", "OK", actions=("Press",)),
                    node("PUSH_BUTTON", "Cancel", actions=("click",)))
        view = bridge.Snapshot(self.session)
        self.assertEqual(view.view["menus"], [])
        self.assertEqual([c["label"] for c, _ in view.targets], ["Size", "Result"])
        size, text = view.view["controls"]
        self.assertEqual((size["kind"], size["disabled"], size["min"], size["max"]),
                         ("range", False, 0, 100))
        self.assertEqual((text["disabled"], text["value"]), (True, "30"))
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(view, {"target": text, "value": "31"})
        bridge.Atspi.Text.get_text.return_value = "31"
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(view, {"target": size, "value": 40})
        self.action.do_action.assert_not_called()
        bridge.Atspi.EditableText.set_text_contents.assert_not_called()
        bridge.Atspi.Value.set_current_value.assert_not_called()

    def test_dialog_requires_a_unique_owned_stable_qt_root(self):
        for change in [
            lambda a, r: setattr(a, "get_toolkit_name", lambda: "gtk"),
            lambda a, r: setattr(a, "get_child_count", lambda: 2),
            lambda a, r: setattr(r, "get_process_id", lambda: 8),
            lambda a, r: setattr(r, "get_parent", lambda: node("FRAME")),
            lambda a, r: setattr(r, "get_relation_set", lambda: [Mock()]),
            lambda a, r: setattr(r, "get_role", node("FILLER").get_role),
            lambda a, r: setattr(r, "actions", ("Press",)),
            lambda a, r: r.flags.remove(S.SENSITIVE),
            lambda a, r: r.flags.remove(S.SHOWING),
            lambda a, r: r.flags.add(S.TRANSIENT),
            lambda a, r: r.flags.add(S.MODAL),
            lambda a, r: setattr(r, "get_name", lambda: "Replaced"),
            lambda a, r: setattr(self.session, "frame", node("DIALOG", r.get_name())),
            lambda a, r: setattr(self.session, "menus", {"Edit"}),
        ]:
            app, root, _, _ = self.dialog()
            self.session.frame = self.session.window()
            change(app, root)
            with self.assertRaisesRegex(bridge.Failure, "WINDOW|SESSION"):
                bridge.Snapshot(self.session)

    def test_dialog_rejects_nested_windows_unbounded_and_ambiguous_controls(self):
        for role in ["DIALOG", "FRAME", "WINDOW", "POPUP_MENU", "MENU_BAR", "PASSWORD_TEXT"]:
            self.dialog(node(role, "Child"))
            with self.assertRaisesRegex(bridge.Failure, "WINDOW|PROTECTED"):
                bridge.Snapshot(self.session)
        _, _, panel, spin = self.dialog()
        panel.actions = ("Press",)
        with self.assertRaisesRegex(bridge.Failure, "WINDOW"):
            bridge.Snapshot(self.session)
        panel.actions = ()
        bridge.Atspi.Value.get_maximum_value.return_value = float("inf")
        with self.assertRaisesRegex(bridge.Failure, "READ"):
            bridge.Snapshot(self.session)
        spin.get_relation_set = lambda: []
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            bridge.Snapshot(self.session)

    def test_only_an_observed_length_change_allows_rereading_text(self):
        api = bridge.Atspi.Text
        api.get_character_count.side_effect = [2, 1, 1, 1]
        api.get_text.side_effect = ["xy", "z"]
        self.assertEqual(bridge.text_of(None), "z")
        api.get_character_count.side_effect = [1, 2] * 3
        api.get_text.side_effect = ["a"] * 3
        with self.assertRaisesRegex(bridge.Failure, "READ"):
            bridge.text_of(None)
        api.get_character_count.side_effect = [3, 3]
        api.get_text.side_effect = ["x"]
        with self.assertRaisesRegex(bridge.Failure, "READ"):
            bridge.text_of(None)

    def test_selection_requires_both_boundaries_and_an_exact_readback(self):
        api = bridge.Atspi.Text
        text = "A🦆B"
        api.get_text.return_value = "🦆"
        for count, start, end, expected in [
            (3, 1, 2, "🦆"), (4, 1, 3, "🦆"), (4, 1, 2, None), (4, 2, 3, None)
        ]:
            api.get_selection.return_value = NS(start_offset=start, end_offset=end)
            self.assertEqual(bridge.selection(None, text, count), expected)
        self.assertEqual(api.get_text.call_count, 2)
        api.get_selection.return_value = NS(start_offset=1, end_offset=3)
        api.get_text.return_value = "x"
        self.assertIsNone(bridge.selection(None, text, 4))

    def test_toggle_state_is_observed_but_never_a_press_argument(self):
        toggle = node("TOGGLE_BUTTON", "Bold", actions=("click",))
        button = node("PUSH_BUTTON", "Apply", actions=("click",))
        button.flags.add(S.PRESSED)
        frame = node("FRAME", "", toggle, button)
        self.session.window = lambda: frame
        snap = bridge.Snapshot(self.session)
        before, plain = snap.view["controls"]
        self.assertEqual(before["kind"], "press")
        self.assertIs(before["value"], False)
        self.assertNotIn("value", plain)
        for target in [before, plain]:
            with self.assertRaisesRegex(bridge.Failure, "INPUT"):
                self.session.act(snap, {"target": target, "value": True})
        for state in [S.CHECKED, S.PRESSED]:
            toggle.flags.add(state)
            self.assertIs(bridge.Snapshot(self.session).targets[0][0]["value"], True)
            with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                self.session.act(snap, {"target": before})
            toggle.flags.remove(state)
        self.action.do_action.assert_not_called()
        toggle.flags.update((S.INDETERMINATE, S.CHECKED))
        snap = bridge.Snapshot(self.session)
        ambiguous = snap.view["controls"][0]
        self.assertNotIn("value", ambiguous)
        self.assertEqual(ambiguous["kind"], "press")
        self.session.act(snap, {"target": ambiguous})
        self.action.do_action.assert_called_once_with(toggle, 0)

    def gtk_window(self, row, *extra, version="4.18.6", toolkit="GTK"):
        frame = node("FRAME", "", row, *extra)
        app = node("APPLICATION", "", frame)
        app.get_toolkit_name = lambda: toolkit
        app.get_toolkit_version = lambda: version
        for parent in (app, frame, row):
            for i in range(parent.get_child_count()):
                child = parent.get_child_at_index(i)
                child.get_parent = lambda parent=parent: parent
                child.flags.discard(S.ENABLED)
        self.session = bridge.Session(NS(pid=7), None, None, None)
        self.session.verify = lambda: None
        self.session.app, self.session.frame = app, frame
        return frame

    def test_observation_bounds_do_not_truncate_deep_or_wide_views(self):
        def observe(depth, width):
            panel = node("PANEL", "", *(node("BUTTON", str(i), actions=("click",))
                                         for i in range(width)))
            for _ in range(depth - 2):
                panel = node("PANEL", "", panel)
            self.gtk_window(panel)
            return bridge.Snapshot(self.session)
        controls = observe(32, 128).view["controls"]
        self.assertEqual(len(controls), 128)
        self.assertEqual(len(controls[-1]["path"]), 32)
        for depth, width in [(33, 1), (2, 129)]:
            with self.assertRaisesRegex(bridge.Failure, "LIMIT"):
                observe(depth, width)
        self.gtk_window(node("PANEL", "", *(node("PANEL") for _ in range(479))))
        with self.assertRaisesRegex(bridge.Failure, "LIMIT"):
            bridge.Snapshot(self.session)

    def test_drawn_calculation_requires_one_visible_inert_integer_display(self):
        def display(value):
            item = node("DRAWING_AREA", "Calculation result")
            item.get_interfaces = lambda: {"Component"}
            item.get_description = lambda: value
            return item

        def observe(*items):
            self.gtk_window(node("PANEL", "", *items))
            return bridge.Snapshot(self.session).view

        for value in ("", "= 0", "= 132", "= −22"):
            view = observe(display(value))
            self.assertEqual(view["calculation"], {"path": [0, 0], "value": value})
            self.assertEqual(view["controls"], [])
        self.assertNotIn("calculation", observe(node("DRAWING_AREA", "Unrelated")))
        inactive = display("= 42")
        inactive.flags.discard(S.SHOWING)
        self.assertNotIn("calculation", observe(inactive))
        active = display("")
        active.get_interfaces = lambda: {"Action"}
        editable = display("")
        editable.flags.add(S.EDITABLE)
        nested = display("")
        nested.get_child_count = lambda: 1
        for items in [(active,), (editable,), (nested,), (display(""), display("= 1")),
                      (display("= 1.5"),), (display("= 01"),), (display("= 1234567890123"),)]:
            with self.assertRaisesRegex(bridge.Failure, "READ"):
                observe(*items)

    def draft(self, *extra, **kwargs):
        doc = node("TEXT")
        doc.flags.discard(S.ENABLED)
        doc.flags.update((S.FOCUSED, S.FOCUSABLE, S.MULTI_LINE, S.EDITABLE))
        doc.get_interfaces = lambda: {"Text", "EditableText"}
        doc.get_relation_set = lambda: []
        doc.value = ""
        bridge.Atspi.Text.get_character_count.side_effect = lambda n: len(n.value)
        bridge.Atspi.Text.get_text.side_effect = lambda n, a, b: n.value[a:b]
        bridge.Atspi.Text.get_n_selections.return_value = 0
        pane = node("SCROLL_PANE", "", doc)
        doc.get_parent = lambda: pane
        tab = node("PANEL", "", pane)
        caption = node("LABEL")
        caption.get_name = tab.get_name = lambda: doc.value or "Blank"
        button = node("BUTTON", "Close", actions=("click",))
        frame = self.gtk_window(tab, caption, button, *extra, **kwargs)
        frame.get_name = lambda: caption.get_name() + " (Draft)"
        frame.flags.add(S.ACTIVE)
        return doc, pane, button, frame

    def test_blank_mode_allows_only_one_strict_write_to_the_initial_empty_body(self):
        doc, _, button, _ = self.draft()
        doc.flags.add(S.ENABLED)
        self.session.app = self.session.menus = None
        self.session.blank = True
        node_frame = node("FRAME", "", doc, button)
        self.session.window = lambda: node_frame
        before = bridge.Snapshot(self.session)
        body, action = before.view["controls"]
        request = {"target": body, "value": "Draft", "strictView": True}
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, request)
        self.session.blank_node = doc
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, {"target": action, "strictView": True})
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, {"target": body, "value": "Draft"})
        doc.value = "existing"
        loaded = bridge.Snapshot(self.session)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(loaded, {**request, "target": loaded.targets[0][0]})
        self.action.do_action.assert_not_called()
        setter = bridge.Atspi.EditableText.set_text_contents
        setter.assert_not_called()
        doc.value = ""
        self.session.act(before, request)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, request)
        setter.assert_called_once_with(doc, "Draft")

    def test_private_gtk_file_requires_the_same_focused_body_and_exact_header_transition(self):
        doc, _, _, frame = self.draft()
        self.session.blank = "python-file"
        self.session.blank_node = doc
        panel, caption = [frame.get_child_at_index(i) for i in (0, 1)]
        panel.get_name = lambda: ""
        frame.get_name = lambda: "Untitled.txt"
        self.assertIsNone(bridge.Snapshot(self.session).document)
        caption.get_name = frame.get_name
        current = bridge.Snapshot(self.session)
        self.assertTrue(current.document)
        self.session.draft = (current.document, "")

        def edit(n, value):
            n.value = value
            frame.get_child_count = lambda: 1
            frame.get_name = lambda: "• Untitled.txt"
            return True

        bridge.Atspi.EditableText.set_text_contents.side_effect = edit
        after = self.session.act(current, dict(target=current.targets[0][0], value="Draft", strictView=True))
        self.assertEqual(after.view["controls"][0]["value"], "Draft")
        for name, count in [("another file", 1), ("• Untitled.txt", 3)]:
            frame.get_name = lambda: name
            frame.get_child_count = lambda: count
            with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                bridge.Snapshot(self.session)

    def test_gtk4_only_the_reviewed_draft_can_change_and_be_read_back(self):
        doc, _, _, _ = self.draft()
        current = bridge.Snapshot(self.session)
        self.assertEqual([c["disabled"] for c, _ in current.targets], [False, True])
        setter = bridge.Atspi.EditableText.set_text_contents
        setter.side_effect = lambda n, v: setattr(n, "value", v) or True
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(current, {"target": current.targets[0][0], "value": "x"})
        setter.assert_not_called()
        for value in ("River", "清晨"):
            current = self.session.act(current, {"target": current.targets[0][0], "value": value,
                                                "strictView": True})
            self.assertEqual(current.view, bridge.Snapshot(self.session).view)
            self.assertEqual(current.targets[0][0]["value"], value)
            self.assertEqual(current.targets[0][0]["groups"], [value])
        doc.value = "unexpected"
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            bridge.Snapshot(self.session)

    def test_gtk4_draft_never_bypasses_focus_editability_or_peer_checks(self):
        def replace_button(_doc, _pane, _button, frame):
            original = frame.get_child_at_index
            replacement = node("BUTTON", "Close", actions=("click",))
            replacement.flags.discard(S.ENABLED)
            frame.get_child_at_index = lambda i: replacement if i == 2 else original(i)

        for change in [
            lambda d, p, b, w: d.flags.discard(S.FOCUSED),
            lambda d, p, b, w: d.flags.discard(S.EDITABLE),
            lambda d, p, b, w: d.flags.add(S.READ_ONLY),
            lambda d, p, b, w: d.flags.discard(S.SENSITIVE),
            lambda d, p, b, w: p.flags.discard(S.SENSITIVE),
            lambda d, p, b, w: p.flags.discard(S.VISIBLE),
            lambda d, p, b, w: w.flags.discard(S.ACTIVE),
            lambda d, p, b, w: setattr(d, "get_interfaces", lambda: {"Text"}),
            lambda d, p, b, w: setattr(d, "value", "already present"),
            replace_button,
        ]:
            nodes = self.draft()
            before = bridge.Snapshot(self.session)
            change(*nodes)
            with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                self.session.act(before, {"target": before.targets[0][0], "value": "x",
                                          "strictView": True})
        self.draft(version="3.24.1")
        self.assertIsNone(bridge.Snapshot(self.session).document)
        other = node("ENTRY")
        other.get_relation_set = lambda: []
        self.draft(other)
        self.assertIsNone(bridge.Snapshot(self.session).document)
        self.draft()
        self.session.menus = set()
        preview = bridge.Snapshot(self.session)
        self.assertTrue(preview.document)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(preview, {"target": preview.targets[0][0], "value": "x",
                                       "strictView": True})
        self.session.menus = {"Edit"}
        self.assertIsNone(bridge.Snapshot(self.session).document)
        bridge.Atspi.EditableText.set_text_contents.assert_not_called()

    def stepper(self, *extra, split=False, **kwargs):
        up = node("BUTTON", "Increase Font Size", actions=("click",))
        down = node("PUSH_BUTTON", "Decrease Font Size", actions=("click",))
        row = node("PANEL", "", *([up] if split else [up, down]), *extra)
        frame = self.gtk_window(row, *([down] if split else []), **kwargs)
        return up, down, row, frame

    def test_gtk4_only_an_unambiguous_sibling_pair_gets_the_sensitivity_exception(self):
        other = [node(role, caption, actions=("click",)) for role, caption in [
            ("BUTTON", "Play"), ("BUTTON", "TAP"), ("BUTTON", "Close"),
            ("TOGGLE_BUTTON", "Mode"), ("CHECK_BOX", "Option")]]
        up, _, _, _ = self.stepper(*other)
        snap = bridge.Snapshot(self.session)
        self.assertEqual([c["label"] for c, _ in snap.targets if not c["disabled"]],
                         ["Increase Font Size", "Decrease Font Size"])
        self.action.do_action.assert_not_called()
        self.session.act(snap, {"target": snap.targets[0][0]})
        self.action.do_action.assert_called_once_with(up, 0)

        for kwargs in [{"version": "3.24.42"}, {"version": "4.18.6suffix"},
                       {"toolkit": "Qt"}, {"split": True}]:
            self.stepper(**kwargs)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        self.stepper(node("BUTTON", "Increase Font Size", actions=("click",)))
        self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        up, _, _, _ = self.stepper(version="3.24.42")
        up.flags.add(S.ENABLED)
        self.assertFalse(bridge.Snapshot(self.session).targets[0][0]["disabled"])

    def test_gtk4_rechecks_both_buttons_and_their_visible_sensitive_ancestors(self):
        for change in [
            lambda u, d, p, f: d.flags.remove(S.SENSITIVE),
            lambda u, d, p, f: u.flags.remove(S.SENSITIVE),
            lambda u, d, p, f: p.flags.remove(S.SENSITIVE),
            lambda u, d, p, f: f.flags.remove(S.SENSITIVE),
            lambda u, d, p, f: p.flags.remove(S.SHOWING),
            lambda u, d, p, f: u.flags.remove(S.VISIBLE),
            lambda u, d, p, f: u.flags.add(S.HAS_POPUP),
            lambda u, d, p, f: p.flags.add(S.MODAL),
            lambda u, d, p, f: setattr(p, "get_process_id", lambda: 8),
            lambda u, d, p, f: setattr(u, "get_role", node("TOGGLE_BUTTON").get_role),
            lambda u, d, p, f: setattr(d, "actions", ("click", "activate")),
            lambda u, d, p, f: setattr(u, "actions", ("press",)),
            lambda u, d, p, f: setattr(d, "get_name", lambda: "Decrease Zoom"),
            lambda u, d, p, f: setattr(u, "get_parent", lambda: f),
        ]:
            tree = self.stepper()
            snap = bridge.Snapshot(self.session)
            change(*tree)
            with self.assertRaisesRegex(bridge.Failure, "CONTROL|WINDOW|SESSION"):
                self.session.act(snap, {"target": snap.targets[0][0]})
        self.action.do_action.assert_not_called()

    def keypad(self, labels="0123456789+−×÷=", *other, split=False, **kwargs):
        buttons = [node("BUTTON", text, actions=("click",)) for text in labels]
        panel = node("PANEL", "", *(buttons[:-1] if split else buttons), *other)
        display = node("TEXT", "Document")
        display.value = ""
        display.flags.update((S.MULTI_LINE, S.EDITABLE))
        display.get_interfaces = lambda: {"Text", "EditableText"}
        display.get_relation_set = lambda: []
        bridge.Atspi.Text.get_character_count.side_effect = lambda n: len(n.value)
        bridge.Atspi.Text.get_text.side_effect = lambda n, a, b: n.value[a:b]
        frame = self.gtk_window(panel, display, *([buttons[-1]] if split else []), **kwargs)
        frame.flags.add(S.ACTIVE)
        return buttons, panel, frame, display

    def test_gtk4_keypad_enables_only_the_fifteen_reviewed_siblings(self):
        for labels in ("478956÷1203×−+=", "0123456789+-*/="):
            others = [node("BUTTON", name, actions=("click",)) for name in
                      ("mod", ".", "C", "Undo", "Close", "Increase Size", "Decrease Size")]
            keys, _, _, display = self.keypad(labels, *others)
            snap = bridge.Snapshot(self.session)
            self.assertEqual([c["label"] for c, _ in snap.targets if not c["disabled"]], list(labels))
            for target, _ in snap.targets[15:]:
                with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                    self.session.act(snap, {"target": target})
            key = {"target": snap.targets[0][0]}
            self.session.menus = frozenset()
            roots = bridge.Snapshot(self.session)
            self.assertEqual(roots.view, {**snap.view, "menus": []})
            with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                self.session.act(roots, key)
            self.session.menus = None
            self.action.do_action.assert_not_called()
            self.action.do_action.side_effect = lambda n, i: setattr(display, "value", n.get_name()) or True
            after = self.session.act(snap, key)
            self.action.do_action.assert_called_once_with(keys[0], 0)
            self.assertEqual(after.targets[-1][0]["value"], labels[0])
            self.assertTrue(after.targets[-1][0]["disabled"])
            self.action.do_action.reset_mock()

    def test_gtk4_keypad_requires_unambiguous_labels_one_panel_and_only_click(self):
        full = "0123456789+−×÷="
        for labels in [full[:-1], full[1:], full + "1", full + "-", full + "*", full + "/",
                       full.replace("3", "03"), full.replace("3", "３"), full.replace("+", "Plus")]:
            self.keypad(labels)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        for kwargs in ({"split": True}, {"version": "3.24.42"}, {"toolkit": "Qt"}):
            self.keypad(**kwargs)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        self.keypad(full, node("BUTTON", "-"))
        self.assertFalse(bridge.Snapshot(self.session).keypad)
        for change in [
            lambda k, p, f: k.flags.remove(S.SHOWING),
            lambda k, p, f: k.flags.remove(S.SENSITIVE),
            lambda k, p, f: k.flags.add(S.HAS_POPUP),
            lambda k, p, f: p.flags.remove(S.SENSITIVE),
            lambda k, p, f: f.flags.remove(S.ACTIVE),
            lambda k, p, f: setattr(k, "actions", ("press",)),
            lambda k, p, f: setattr(k, "actions", ("click", "focus")),
            lambda k, p, f: setattr(k, "get_role", node("TOGGLE_BUTTON").get_role),
            lambda k, p, f: setattr(p, "get_role", node("GROUPING").get_role),
            lambda k, p, f: setattr(self.session, "menus", frozenset(["Edit"])),
        ]:
            keys, panel, frame, _ = self.keypad()
            change(keys[-1], panel, frame)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        self.action.do_action.assert_not_called()

    def test_gtk4_keypad_rechecks_the_full_view_and_objects_before_and_after_dispatch(self):
        keys, panel, _, display = self.keypad()
        snap = bridge.Snapshot(self.session)
        request = {"target": snap.targets[0][0]}
        with self.assertRaisesRegex(bridge.Failure, "INPUT"):
            self.session.act(snap, {**request, "value": 0})
        display.value = "1"
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(snap, request)
        display.value = ""
        other = node("BUTTON", "=", actions=("click",))
        other.flags.remove(S.ENABLED)
        other.get_parent = lambda: panel
        panel.get_child_at_index = [*keys[:-1], other].__getitem__
        self.assertEqual(bridge.Snapshot(self.session).view, snap.view)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(snap, request)
        self.action.do_action.assert_not_called()
        panel.get_child_at_index = keys.__getitem__
        self.action.do_action.side_effect = lambda n, i: keys[-1].flags.remove(S.SENSITIVE) or True
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(snap, request)
        self.action.do_action.assert_called_once_with(keys[0], 0)

    def choices(self, *labels, **kwargs):
        buttons = [node("TOGGLE_BUTTON", name, actions=("click",)) for name in labels]
        buttons[0].flags.add(S.CHECKED)
        row = node("PANEL", "", *buttons)
        play = node("BUTTON", "Play", actions=("click",))
        self.gtk_window(row, play, **kwargs)
        return row, buttons

    def test_gtk4_choice_requires_review_and_a_single_confirmed_transition(self):
        _, buttons = self.choices("4/4 Time", "3/4 Time", "6/8 Time", "2/4 Time")
        before = bridge.Snapshot(self.session)
        controls = before.view["controls"]
        self.assertEqual([c["disabled"] for c in controls], [False] * 4 + [True])
        self.session.menus = frozenset()
        roots = bridge.Snapshot(self.session)
        self.assertEqual(roots.view, {**before.view, "menus": []})
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(roots, {"target": controls[1], "strictView": True})
        self.session.menus = None
        for request in [{"target": controls[1]}, {"target": controls[0], "strictView": True},
                        {"target": controls[1], "strictView": True, "value": True}]:
            with self.assertRaisesRegex(bridge.Failure, "CONTROL|INPUT"):
                self.session.act(before, request)
        self.action.do_action.assert_not_called()

        def select(button, index):
            buttons[0].flags.remove(S.CHECKED)
            button.flags.add(S.PRESSED)
            return True
        self.action.do_action.side_effect = select
        after = self.session.act(before, {"target": controls[1], "strictView": True})
        self.assertEqual([c.get("value") for c, _ in after.targets], [False, True, False, False, None])
        self.action.do_action.assert_called_once_with(buttons[1], 0)

    def test_gtk4_choice_only_accepts_one_complete_unambiguous_row(self):
        for labels in [
            ["1 Size"], [f"{i} Size" for i in range(7)], ["Small Size", "small Size"],
            ["Small Size", "Large Font"], ["A B", "C B"], ["A/B/C Size", "M Size"],
            ["A Mode", "Play Mode"], ["A Mode", "TAP Mode"], ["A Mode", "Save Mode"],
            ["A Mode", "Token Mode"],
        ]:
            self.choices(*labels)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        for kwargs in [{"version": "3.24.42"}, {"toolkit": "Qt"}]:
            self.choices("Small Size", "Large Size", **kwargs)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))

        for change in [
            lambda r, a, b: a.flags.remove(S.CHECKED),
            lambda r, a, b: b.flags.add(S.CHECKED),
            lambda r, a, b: b.flags.add(S.INDETERMINATE),
            lambda r, a, b: b.flags.add(S.HAS_POPUP),
            lambda r, a, b: a.flags.remove(S.SENSITIVE),
            lambda r, a, b: r.flags.remove(S.VISIBLE),
            lambda r, a, b: setattr(a, "actions", ("click", "activate")),
            lambda r, a, b: setattr(b, "get_role", node("BUTTON").get_role),
            lambda r, a, b: setattr(self.session, "menus", frozenset(["Edit"])),
        ]:
            row, buttons = self.choices("1.5 Zoom", "2 Zoom")
            change(row, *buttons)
            self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))
        # A hidden sibling cannot be silently omitted to form a valid pair.
        _, buttons = self.choices("A Size", "B Size", "C Size")
        buttons[-1].flags.remove(S.SHOWING)
        self.assertTrue(all(c["disabled"] for c, _ in bridge.Snapshot(self.session).targets))

    def test_gtk4_choice_rechecks_peers_and_denies_stale_or_unconfirmed_presses(self):
        row, buttons = self.choices("A-1 Mode", "A-2 Mode", "A-3 Mode")
        before = bridge.Snapshot(self.session)
        request = {"target": before.targets[1][0], "strictView": True}
        # A sibling is replaced by an indistinguishable object.
        replacement = node("TOGGLE_BUTTON", "A-3 Mode", actions=("click",))
        replacement.flags.remove(S.ENABLED)
        replacement.get_parent = lambda: row
        row.get_child_at_index = [*buttons[:2], replacement].__getitem__
        self.assertEqual(bridge.Snapshot(self.session).view, before.view)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, request)
        row.get_child_at_index = buttons.__getitem__
        buttons[0].flags.remove(S.CHECKED)
        buttons[2].flags.add(S.CHECKED)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, request)
        self.action.do_action.assert_not_called()
        # A successful action acknowledgement alone is insufficient.
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(bridge.Snapshot(self.session), request)
        self.action.do_action.assert_called_once_with(buttons[1], 0)

    def test_strict_view_rechecks_untouched_controls_before_dispatch(self):
        first = node("TOGGLE_BUTTON", "Bold", actions=("click",))
        other = node("TOGGLE_BUTTON", "Italic", actions=("click",))
        frame = node("FRAME", "", first, other)
        self.session.window = lambda: frame
        before = bridge.Snapshot(self.session)
        target = before.view["controls"][0]
        other.flags.add(S.CHECKED)
        with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
            self.session.act(before, {"target": target, "strictView": True})
        self.action.do_action.assert_not_called()
        other.flags.remove(S.CHECKED)
        self.session.act(before, {"target": target, "strictView": True})
        self.action.do_action.assert_called_once_with(first, 0)

    def test_hidden_or_ambiguous_menu_leaf_is_never_pressed(self):
        leaf = node("MENU_ITEM", "Édit", actions=("Press",), hidden=True)
        twin = node("MENU_ITEM", "E\u0301dit", actions=("Press",))
        for items in [(leaf, twin), (leaf,)]:
            popup = node("POPUP_MENU", "", *items, hidden=True)
            heading = node("MENU_ITEM", "Edit", popup, actions=("ShowMenu",))
            frame = node("FRAME", "", node("MENU_BAR", "", heading))
            self.session.window = lambda: frame
            snap = bridge.Snapshot(self.session)
            self.action.do_action.assert_not_called()
            if len(items) == 2:
                self.assertEqual(snap.targets, [])
                continue
            # The popup opens, but the requested command stays hidden.
            self.action.do_action.side_effect = lambda n, i: popup.flags.update(heading.flags) or True
            with self.assertRaisesRegex(bridge.Failure, "CONTROL"):
                self.session.act(snap, {"target": snap.targets[0][0]})
            self.action.do_action.assert_called_once_with(heading, 0)


if __name__ == "__main__":
    unittest.main()
