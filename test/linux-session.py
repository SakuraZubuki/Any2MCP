"""Exercise the real bridge predicates without importing GI or opening a display."""

import importlib.util
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location(
    "bridge", Path(__file__).resolve().parents[1] / "runtime/linux/Session.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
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


class SessionTests(unittest.TestCase):
    def setUp(self):
        bridge.Atspi = Mock()
        self.action = bridge.Atspi.Action
        self.action.get_n_actions.side_effect = lambda n: len(n.actions)
        self.action.get_action_name.side_effect = lambda n, i: n.actions[i]
        self.session = bridge.Session(NS(pid=7), None, None, {"Edit"})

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
