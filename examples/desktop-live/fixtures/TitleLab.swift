import AppKit

private let ink = NSColor(srgbRed: 0.08, green: 0.23, blue: 0.23, alpha: 1)
private let moss = NSColor(srgbRed: 0.16, green: 0.40, blue: 0.37, alpha: 1)
private let paper = NSColor(srgbRed: 0.97, green: 0.96, blue: 0.93, alpha: 1)
private let lime = NSColor(srgbRed: 0.81, green: 0.91, blue: 0.64, alpha: 1)

private class Canvas: NSView {
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        paper.setFill()
        bounds.fill()
    }

    @discardableResult
    func label(_ value: String, _ frame: NSRect, _ size: CGFloat,
               _ weight: NSFont.Weight = .regular, _ color: NSColor = ink) -> NSTextField {
        let label = NSTextField(labelWithString: value)
        label.frame = frame
        label.font = .systemFont(ofSize: size, weight: weight)
        label.textColor = color
        addSubview(label)
        return label
    }
}

// Registration marks frame the proof without adding extra controls.
private final class Proof: Canvas {
    override func draw(_ dirtyRect: NSRect) {
        ink.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 21, yRadius: 21).fill()
        lime.withAlphaComponent(0.55).setStroke()
        let marks = NSBezierPath()
        for x in [CGFloat(25), bounds.width - 25] {
            for y in [CGFloat(86), bounds.height - 86] {
                marks.move(to: NSPoint(x: x - 5, y: y))
                marks.line(to: NSPoint(x: x + 5, y: y))
                marks.move(to: NSPoint(x: x, y: y - 5))
                marks.line(to: NSPoint(x: x, y: y + 5))
            }
        }
        marks.lineWidth = 1
        marks.stroke()
    }
}

private final class TitleLab: NSObject, NSApplicationDelegate {
    private let stage = Canvas(frame: NSMakeRect(0, 0, 850, 494))
    private let converter = Canvas(frame: NSMakeRect(443, 301, 375, 155))
    private let title = NSTextField(string: "")
    private let size = NSTextField(string: "12")
    private let upper = NSButton(checkboxWithTitle: "英文大写", target: nil, action: nil)
    private let brackets = NSButton(checkboxWithTitle: "加书名号", target: nil, action: nil)
    private var preview: NSTextField!
    private var count: NSTextField!
    private var length: NSTextField!
    private var window: NSWindow!

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: stage.frame, styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
        window.title = "字样工坊"
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.appearance = NSAppearance(named: .aqua)
        window.backgroundColor = paper
        window.contentView = stage
        stage.label("字样工坊", NSMakeRect(30, 17, 190, 42), 28, .bold)
        stage.label("标题排版与字号换算", NSMakeRect(31, 56, 300, 24), 14, .medium, moss)

        let proof = Proof(frame: NSMakeRect(30, 99, 382, 364))
        stage.addSubview(proof)
        proof.label("版面预览", NSMakeRect(24, 23, 160, 26), 15, .semibold, lime)
        preview = proof.label("—", NSMakeRect(21, 156, 340, 52), 36, .semibold, paper)
        preview.cell?.wraps = true
        preview.maximumNumberOfLines = 4
        preview.lineBreakMode = .byCharWrapping
        preview.alignment = .center
        preview.setAccessibilityLabel("排版结果")
        count = proof.label("0 字", NSMakeRect(24, 314, 140, 26), 16, .semibold, lime)
        count.setAccessibilityLabel("字符数")
        proof.label("含标点和空格", NSMakeRect(214, 316, 143, 22), 13, .regular, paper).alignment = .right

        stage.label("标题", NSMakeRect(443, 98, 340, 25), 16, .semibold)
        title.placeholderString = "输入要排版的文字"
        addField(title, "标题", to: stage, frame: NSMakeRect(443, 130, 375, 31))
        for (i, box) in [upper, brackets].enumerated() {
            box.frame = NSMakeRect(443 + CGFloat(i) * 160, 178, 143, 29)
            box.setAccessibilityLabel(box.title)
            box.font = .systemFont(ofSize: 15)
            stage.addSubview(box)
        }
        addButton("生成标题", #selector(formatTitle), to: stage, x: 440, y: 222, width: 188)
        addButton("显示字号", #selector(toggleConverter(_:)), to: stage, x: 638, y: 222,
                  width: 183, primary: false)
        stage.label("生成时自动合并多余空格。", NSMakeRect(444, 266, 365, 22), 13, .regular, moss)

        converter.label("字号", NSMakeRect(0, 7, 80, 22), 15, .semibold)
        addField(size, "字号", to: converter, frame: NSMakeRect(0, 38, 128, 31))
        converter.label("pt", NSMakeRect(137, 42, 36, 24), 15, .medium, moss)
        addButton("换算字号", #selector(convert), to: converter, x: 195, y: 34, width: 183)
        length = converter.label("— mm", NSMakeRect(0, 88, 225, 36), 24, .semibold)
        length.setAccessibilityLabel("毫米数")
        converter.label("72 pt = 25.4 mm", NSMakeRect(194, 97, 180, 25), 13, .regular, moss).alignment = .right
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    private func addField(_ field: NSTextField, _ name: String, to parent: NSView, frame: NSRect) {
        field.controlSize = .large
        field.bezelStyle = .roundedBezel
        field.font = .systemFont(ofSize: 17)
        field.textColor = ink
        field.maximumNumberOfLines = 1
        field.frame = frame
        field.setAccessibilityLabel(name)
        parent.addSubview(field)
    }

    private func addButton(_ name: String, _ action: Selector, to parent: NSView,
                           x: CGFloat, y: CGFloat, width: CGFloat, primary: Bool = true) {
        let button = NSButton(title: name, target: self, action: action)
        button.bezelStyle = .rounded
        button.controlSize = .large
        button.font = .systemFont(ofSize: 15, weight: .semibold)
        button.frame = NSMakeRect(x, y, width, 38)
        if primary { button.bezelColor = moss }
        button.setAccessibilityLabel(name)
        parent.addSubview(button)
    }

    private func proofText(_ text: String, size: CGFloat) {
        preview.font = .systemFont(ofSize: size, weight: .semibold)
        preview.stringValue = text
        let height = min(168, ceil(preview.cell!.cellSize(forBounds: NSMakeRect(0, 0, 340, 168)).height) + 4)
        preview.frame = NSMakeRect(21, 182 - height / 2, 340, height)
    }

    @objc private func formatTitle() {
        var result = title.stringValue.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        guard !result.isEmpty, result.count <= 60 else {
            proofText("请输入 1 至 60 个字符", size: 19)
            count.stringValue = "—"
            return
        }
        if upper.state == .on { result = result.uppercased() }
        if brackets.state == .on { result = "《" + result + "》" }
        proofText(result, size: result.count > 30 ? 17 : (result.count > 12 ? 24 : 34))
        count.stringValue = "\(result.count) 字"
    }

    @objc private func toggleConverter(_ sender: NSButton) {
        if converter.superview == nil {
            stage.addSubview(converter)
            sender.title = "隐藏字号"
        } else {
            converter.removeFromSuperview()
            sender.title = "显示字号"
        }
        sender.setAccessibilityLabel(sender.title)
    }

    @objc private func convert() {
        let raw = size.stringValue.trimmingCharacters(in: .whitespaces)
        guard let points = Double(raw), points.isFinite, points > 0, points <= 999 else {
            length.stringValue = "请输入 0 至 999 之间的正数"
            length.font = .systemFont(ofSize: 14, weight: .medium)
            return
        }
        length.font = .systemFont(ofSize: 24, weight: .semibold)
        length.stringValue = String(format: "%.2f mm", locale: Locale(identifier: "en_US_POSIX"),
                                    points * 25.4 / 72)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
private let delegate = TitleLab()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
