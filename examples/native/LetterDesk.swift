import AppKit

// Self-contained view. No tool names, example data or automation code.
private final class LetterDesk: NSView {
    let entry = NSTextField(string: "")
    let result = NSTextField(labelWithString: "")

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 380, height: 180))
        entry.placeholderString = "标题"
        let caps = NSButton(title: "全大写", target: self, action: #selector(uppercase))
        let words = NSButton(title: "词首大写", target: self, action: #selector(capitalize))
        let controls: [NSView] = [entry, words, caps, result]
        for (row, control) in controls.enumerated() {
            control.frame = NSRect(x: 16, y: 132 - row * 36, width: 348, height: 30)
            addSubview(control)
        }
    }
    required init?(coder: NSCoder) { nil }

    @objc func uppercase() { result.stringValue = entry.stringValue.uppercased() }
    @objc func capitalize() { result.stringValue = entry.stringValue.capitalized }
}
@MainActor func makePanel() -> NSView { LetterDesk() }
