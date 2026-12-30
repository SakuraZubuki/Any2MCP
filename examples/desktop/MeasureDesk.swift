import AppKit
import Foundation

// This process owns every control it operates. No AX trust, Apple events, or running app
// enumeration is needed. The GUI is available only to someone running the demo by hand.
let demoID = "org.any2mcp.MeasureDesk"
enum Failure: Error { case unavailable, invalid, unsupported }

final class MeasureDesk: NSObject {
    let view = NSStackView()
    let input = NSTextField(string: "")
    let output = NSTextField(labelWithString: "")
    var buttons: [NSButton] { view.arrangedSubviews.compactMap { $0 as? NSButton } }

    override init() {
        super.init()
        view.orientation = .vertical
        view.alignment = .leading
        view.spacing = 12
        view.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        input.placeholderString = "Text to measure"
        input.widthAnchor.constraint(equalToConstant: 360).isActive = true
        view.addArrangedSubview(input)
        for (id, title) in [("characters", "Count characters"), ("words", "Count words"),
                            ("lines", "Count lines"), ("bytes", "Count UTF-8 bytes")] {
            let button = NSButton(title: title, target: self, action: #selector(calculate(_:)))
            button.identifier = NSUserInterfaceItemIdentifier(id)
            button.setAccessibilityLabel(title)
            view.addArrangedSubview(button)
        }
        view.addArrangedSubview(output)
    }

    @objc private func calculate(_ sender: NSButton) {
        let text = input.stringValue
        let value: Int
        switch sender.identifier?.rawValue {
        case "characters": value = text.count
        case "words": value = text.split(whereSeparator: { $0.isWhitespace }).count
        case "lines": value = text.split(omittingEmptySubsequences: false, whereSeparator: { $0.isNewline }).count
        case "bytes": value = text.utf8.count
        default: return
        }
        output.stringValue = String(value)
    }

    func perform(_ id: String, _ text: String) throws -> String {
        guard let button = buttons.first(where: { $0.identifier?.rawValue == id }),
              button.isEnabled, let action = button.action else { throw Failure.unsupported }
        input.stringValue = text
        output.stringValue = ""
        guard button.sendAction(action, to: self), !output.stringValue.isEmpty else { throw Failure.invalid }
        return output.stringValue
    }

    func show() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 410, height: 250),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "MeasureDesk"
        window.contentView = view
        window.standardWindowButton(.closeButton)?.target = NSApp
        window.standardWindowButton(.closeButton)?.action = #selector(NSApplication.terminate(_:))
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        withExtendedLifetime(window) { NSApp.run() }
    }
}

// Read names and signatures only, without evaluating scripts, loading bundles or resolving imports.
final class DictionaryTerms: NSObject, XMLParserDelegate {
    var commands: [[String:String]] = []
    var name: String?
    var parameters: [String] = []
    var result = ""

    func parser(_ parser: XMLParser, didStartElement key: String, namespaceURI: String?,
                qualifiedName: String?, attributes attrs: [String:String] = [:]) {
        switch key {
        case "command":
            name = attrs["hidden"] == "yes" ? nil : attrs["name"]
            parameters = []
            result = "unspecified"
        case "parameter", "direct-parameter":
            if name != nil { parameters.append(attrs["name"] ?? "direct") }
        case "result": result = attrs["type"] ?? "unspecified"
        default: break
        }
    }
    func parser(_ parser: XMLParser, didEndElement key: String, namespaceURI: String?,
                qualifiedName: String?) {
        guard key == "command", let command = name else { return }
        commands.append(["name": command, "parameters": parameters.joined(separator: ", "), "returns": result])
        name = nil
    }

    static func read(_ bundle: URL, _ file: String?) -> [[String:String]] {
        guard let file, file.hasSuffix(".sdef"), !file.contains("/") else { return [] }
        let resources = bundle.appendingPathComponent("Contents/Resources").resolvingSymlinksInPath()
        let url = resources.appendingPathComponent(file).resolvingSymlinksInPath()
        guard resources.path.hasPrefix(bundle.path + "/"), url.deletingLastPathComponent().path == resources.path,
              let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 2097152,
              let data = try? Data(contentsOf: url), let xml = String(data: data, encoding: .utf8),
              !xml.localizedCaseInsensitiveContains("<!ENTITY") else { return [] }
        let reader = DictionaryTerms()
        let parser = XMLParser(data: data)
        parser.delegate = reader
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        return parser.parse() ? reader.commands : []
    }
}

func inspect(_ app: String) throws -> [String:Any] {
    guard let path = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app),
          path.isFileURL, path.pathExtension == "app" else { throw Failure.unavailable }
    let bundle = path.resolvingSymlinksInPath()
    let plist = bundle.appendingPathComponent("Contents/Info.plist").resolvingSymlinksInPath()
    guard plist.path.hasPrefix(bundle.path + "/"),
          let size = try? plist.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 4194304,
          let data = try? Data(contentsOf: plist),
          let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String:Any],
          info["CFBundleIdentifier"] as? String == app else { throw Failure.invalid }
    let entries = info["CFBundleDocumentTypes"] as? [[String:Any]] ?? []
    var types: [[String:String]] = []
    for entry in entries {
        guard let role = entry["CFBundleTypeRole"] as? String,
              ["Editor", "Viewer", "Shell"].contains(role) else { continue }
        for type in entry["LSItemContentTypes"] as? [String] ?? [] {
            types.append(["type": type, "role": role])
        }
    }
    let commands = DictionaryTerms.read(bundle, info["OSAScriptingDefinition"] as? String)
    return ["app": app, "version": info["CFBundleShortVersionString"] as? String ?? "unknown",
            "types": types, "commands": commands, "controls": []]
}

struct Request: Decodable {
    let app: String
    let action: String?
    let text: String?
}

func run() throws {
    if CommandLine.arguments.dropFirst().first == "--show" {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)
        MeasureDesk().show()
        return
    }
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    var answer: [String:Any]
    if request.app == demoID {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let desk = MeasureDesk()
        // Each action must produce a distinct known answer before it may be advertised.
        let expected = ["characters": "6", "words": "3", "lines": "2", "bytes": "10"]
        let controls = try desk.buttons.map { button -> [String:String] in
            guard let id = button.identifier?.rawValue, let title = button.accessibilityLabel(),
                  let known = expected[id], try desk.perform(id, "é 😀\nXY") == known else { throw Failure.invalid }
            return ["id": id, "title": title]
        }
        answer = ["app": demoID, "version": "1.0", "controls": controls, "types": [], "commands": []]
        if let action = request.action, let text = request.text {
            answer["result"] = try desk.perform(action, text)
        }
    } else {
        guard request.action == nil else { throw Failure.unsupported }
        answer = try inspect(request.app)
    }
    let payload = try JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys])
    FileHandle.standardOutput.write(payload)
}

do { try run() } catch {
    FileHandle.standardError.write(Data("Desktop unavailable or unsupported.\n".utf8))
    exit(1)
}
