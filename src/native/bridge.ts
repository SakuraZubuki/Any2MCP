// Fixed main.swift, packaged as a constant so installed builds use the same bridge.
// The reviewed panel is compiled as a separate file. No interpolation of inputs or selectors.
export const bridge = String.raw`
import Foundation
import AppKit
import CryptoKit

private typealias Path = [Int]
private enum Failure: Error { case unsupported, changed, invalid }
private struct Attempt: Decodable {
    let fields: [Path]
    let button: Path
    let outputs: [Path]
}
private struct Request: Decodable {
    let layoutDigest: String?
    let values: [String]?
    let attempts: [Attempt]?
}
private struct Node: Encodable {
    let path: Path
    let role: String
    let type: String
    let identifier: String
    let label: String
    let detail: String
}
private struct Catalog: Encodable {
    let layoutDigest: String
    let inputs: [Path]
    let buttons: [Path]
    let outputs: [Path]
}

@MainActor private final class Inspection {
    let root: NSView
    var nodes: [Node] = []
    var inputs: [Path] = []
    var buttons: [Path] = []
    var outputs: [Path] = []
    var controls: [Path:NSControl] = [:]

    init() throws {
        root = makePanel()
        guard root.window == nil, root.superview == nil else { throw Failure.unsupported }
        try visit(root, [])
        guard (1...3).contains(inputs.count), (1...4).contains(buttons.count),
              (1...4).contains(outputs.count) else { throw Failure.unsupported }
    }
    func visit(_ view: NSView, _ path: Path) throws {
        guard path.count <= 8, nodes.count < 64, !view.isHidden, view.alphaValue > 0 else {
            throw Failure.unsupported
        }
        func mark(_ role: String, _ detail: String) {
            nodes.append(Node(path: path, role: role, type: NSStringFromClass(type(of: view)),
                   identifier: view.identifier?.rawValue ?? "", label: view.accessibilityLabel() ?? "", detail: detail))
        }
        if let field = view as? NSTextField {
            guard !(field is NSSecureTextField), field.isEnabled, field.formatter == nil else { throw Failure.unsupported }
            if field.isEditable {
                guard field.stringValue.isEmpty else { throw Failure.unsupported }
                mark("input", field.placeholderString ?? "")
                inputs.append(path)
            } else if field.stringValue.isEmpty {
                mark("display", "")
                outputs.append(path)
            } else {
                mark("label", field.stringValue)
            }
            controls[path] = field
        } else if let button = view as? NSButton {
            guard button.isEnabled, !button.title.isEmpty, let action = button.action,
                  let target = button.target as? NSView, (target === root || target.isDescendant(of: root)),
                  target.responds(to: action) else { throw Failure.unsupported }
            mark("button", button.title + "|" + NSStringFromSelector(action))
            buttons.append(path)
            controls[path] = button
        } else {
            guard !(view is NSControl) else { throw Failure.unsupported }
            let stack = view as? NSStackView
            mark("container", stack.map { $0.orientation == .vertical ? "vertical" : "horizontal" } ?? "")
            for (i, child) in (stack?.arrangedSubviews ?? view.subviews).enumerated() {
                try visit(child, path + [i])
            }
        }
    }
    func catalog() throws -> Catalog {
        let json = JSONEncoder()
        json.outputFormatting = [.sortedKeys]
        let digest = SHA256.hash(data: try json.encode(nodes)).map { String(format: "%02x", $0) }.joined()
        return Catalog(layoutDigest: digest, inputs: inputs, buttons: buttons, outputs: outputs)
    }
    func dispatch(_ attempt: Attempt, _ values: [String]) throws -> [String] {
        guard values.count == inputs.count, attempt.fields.count == inputs.count,
              Set(attempt.fields) == Set(inputs), buttons.contains(attempt.button),
              Set(attempt.outputs).isSubset(of: Set(outputs)), let button = controls[attempt.button] as? NSButton,
              let action = button.action, let target = button.target else { throw Failure.invalid }
        for (path, value) in zip(attempt.fields, values) {
            guard let field = controls[path] as? NSTextField else { throw Failure.invalid }
            field.stringValue = value
            guard field.stringValue == value else { throw Failure.invalid }
        }
        guard button.action == action, button.target === target, button.isEnabled,
              !button.isHiddenOrHasHiddenAncestor, button.isDescendant(of: root),
              outputs.allSatisfy({ controls[$0]?.stringValue == "" }),
              button.sendAction(action, to: target) else { throw Failure.invalid }
        return try attempt.outputs.map { path in
            guard let field = controls[path] as? NSTextField, !field.isHiddenOrHasHiddenAncestor,
                  field.isDescendant(of: root), field.alphaValue > 0, field.stringValue.utf16.count <= 4096 else { throw Failure.invalid }
            return field.stringValue
        }
    }
}

@MainActor private func run() throws -> Data {
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    _ = NSApplication.shared
    NSApp.setActivationPolicy(.prohibited)
    guard NSApp.activationPolicy() == .prohibited else { throw Failure.unsupported }
    let json = JSONEncoder()
    guard let digest = request.layoutDigest else { return try json.encode(Inspection().catalog()) }
    guard let attempts = request.attempts, (1...24).contains(attempts.count),
          let values = request.values else { throw Failure.invalid }
    var results: [[String]] = []
    for attempt in attempts {
        let panel = try Inspection()
        guard try panel.catalog().layoutDigest == digest else { throw Failure.changed }
        results.append(try panel.dispatch(attempt, values))
    }
    return try json.encode(results)
}
@main private struct NativeBridge {
    @MainActor static func main() {
        do { FileHandle.standardOutput.write(try run()) }
        catch Failure.changed { exit(21) }
        catch { exit(20) }
    }
}
`
