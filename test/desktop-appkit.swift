// Append to the ReviewDesk source before its GUI entry point. Exercise the
// actual in-process controls without launching an app or attaching to AX.
private typealias Object = [String: Any]
private enum Failure: String, Error { case bundle, input, control, window }
private struct Target {
    let info: Object
    let perform: (Any?) throws -> Void
}

private func json(_ data: Object) throws -> Data {
    try JSONSerialization.data(withJSONObject: data, options: [.sortedKeys])
}

private func reply(_ data: Object) throws {
    var line = try json(data)
    line.append(10)
    try FileHandle.standardOutput.write(contentsOf: line)
}

@preconcurrency @MainActor
private func runDesk() throws {
    let args = CommandLine.arguments
    guard (3...4).contains(args.count),
          let bundle = Bundle(url: URL(fileURLWithPath: args[1], isDirectory: true)),
          let identifier = bundle.bundleIdentifier, identifier == "org.any2mcp.fixtures.ReviewDesk",
          let title = bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
    else { throw Failure.bundle }
    let scope = args.count == 4
        ? try JSONDecoder().decode([String].self, from: Data(args[3].utf8)) : nil
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let (root, bar) = makeReviewDesk()

    func inspect() throws -> (Object, [Target]) {
        guard app.activationPolicy() == .prohibited, app.windows.isEmpty, root.window == nil
        else { throw Failure.window }
        var lines = [String]()
        var targets = [Target]()
        var view: Object = ["title": title]
        for (i, group) in root.subviews.enumerated() {
            guard group.accessibilityRole() == .group, !group.isHidden,
                  let name = group.accessibilityTitle() ?? group.accessibilityLabel()
            else { throw Failure.control }
            for (j, child) in group.subviews.enumerated() {
                guard let node = child as? NSControl, !node.isHidden,
                      let label = node.accessibilityLabel() else { throw Failure.control }
                var info: Object = ["label": label, "groups": [name], "path": [i, j],
                                    "identifier": node.accessibilityIdentifier(),
                                    "disabled": !node.isEnabled]
                if let field = node as? NSTextField {
                    if !field.isEditable {
                        let value = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
                        lines.append(value.isEmpty || value == label ? label : label + " = " + value)
                        continue
                    }
                    info["kind"] = "text"
                    info["role"] = "AXTextField"
                    info["value"] = field.stringValue
                    targets.append(Target(info: info) { value in
                        guard let text = value as? String, text.utf16.count <= 512,
                              text.rangeOfCharacter(from: .controlCharacters) == nil
                        else { throw Failure.input }
                        field.stringValue = text
                    })
                } else if let button = node as? NSButton {
                    info["kind"] = "press"
                    info["role"] = "AXButton"
                    targets.append(Target(info: info) { value in
                        guard value == nil else { throw Failure.input }
                        button.performClick(nil)
                    })
                }
            }
        }
        func visit(_ menu: NSMenu, groups: [String], path: [Int]) {
            for (index, item) in menu.items.enumerated() where !item.isHidden && !item.isSeparatorItem {
                let next = path + [0, index]
                if let branch = item.submenu {
                    visit(branch, groups: groups + [item.title], path: next)
                } else if item.action != nil, item.target != nil {
                    let info: Object = ["kind": "menu", "role": "AXMenuItem", "identifier": "",
                                        "label": item.title, "groups": groups, "path": next,
                                        "disabled": !item.isEnabled]
                    targets.append(Target(info: info) { value in
                        guard value == nil else { throw Failure.input }
                        menu.performActionForItem(at: index)
                    })
                }
            }
        }
        if let scope {
            let roots = bar.items.enumerated().dropFirst().filter { !$0.element.isHidden }
            view["menus"] = roots.map { $0.element.title }
            for (index, item) in roots where scope.contains(item.title) {
                if let menu = item.submenu { visit(menu, groups: [item.title], path: [index]) }
            }
        }
        view["lines"] = lines
        view["controls"] = targets.map { $0.info }
        return (view, targets)
    }

    try reply(["bundle": identifier, "view": try inspect().0])
    while let line = readLine() {
        guard line.utf8.count <= 65536,
              let request = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object,
              request.keys.allSatisfy({ $0 == "target" || $0 == "value" })
        else { throw Failure.input }
        if !request.isEmpty {
            guard let target = request["target"] as? Object else { throw Failure.input }
            let matches = try inspect().1.filter {
                $0.info["label"] as? String == target["label"] as? String &&
                $0.info["groups"] as? [String] == target["groups"] as? [String]
            }
            guard matches.count == 1, let found = matches.first, found.info["disabled"] as? Bool == false,
                  try json(found.info) == json(target) else { throw Failure.control }
            try found.perform(request["value"])
        }
        try reply(["view": try inspect().0])
    }
}

do { try runDesk() }
catch let failure as Failure { try? reply(["error": "DESKTOP_" + failure.rawValue.uppercased()]) }
catch { try? reply(["error": "DESKTOP_SESSION"]) }
