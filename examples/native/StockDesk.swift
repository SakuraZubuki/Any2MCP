import AppKit

// A nested layout with two input boxes, two buttons and two live displays.
private final class StockDesk: NSView {
    let reserved = NSTextField(string: "")
    let total = NSTextField(string: "")
    let balance = NSTextField(labelWithString: "")
    let notice = NSTextField(labelWithString: "")

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 440, height: 160))
        reserved.placeholderString = "预留量"
        total.placeholderString = "在库量"
        let inputs = NSStackView(views: [total, reserved])
        let release = NSButton(title: "退回预留", target: self, action: #selector(add))
        let allocate = NSButton(title: "分配预留", target: self, action: #selector(subtract))
        let actions = NSStackView(views: [release, allocate])
        let displays = NSStackView(views: [notice, balance])
        let layout = NSStackView(views: [inputs, actions, displays])
        layout.orientation = .vertical
        layout.frame = bounds.insetBy(dx: 12, dy: 12)
        addSubview(layout)
    }
    required init?(coder: NSCoder) { nil }

    private func update(sign: Int) {
        guard let available = Int(total.stringValue), (0...999999).contains(available),
              let held = Int(reserved.stringValue), (0...999999).contains(held) else {
            notice.stringValue = "请输入有效数量"
            return
        }
        balance.stringValue = String(available + sign * held)
        notice.stringValue = "已计算"
    }
    @objc func add() { update(sign: 1) }
    @objc func subtract() { update(sign: -1) }
}

@MainActor func makePanel() -> NSView { StockDesk() }
