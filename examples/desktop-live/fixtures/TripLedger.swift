import AppKit

private let navy = NSColor(srgbRed: 0.09, green: 0.16, blue: 0.29, alpha: 1)
private let blue = NSColor(srgbRed: 0.12, green: 0.32, blue: 0.69, alpha: 1)
private let slate = NSColor(srgbRed: 0.28, green: 0.35, blue: 0.46, alpha: 1)
private let mist = NSColor(srgbRed: 0.93, green: 0.95, blue: 0.98, alpha: 1)

// A hand-drawn horizon for the header. All live information is in AppKit controls.
private final class Horizon: NSView {
    override func draw(_ dirtyRect: NSRect) {
        navy.setFill()
        bounds.fill()
        NSColor(srgbRed: 1, green: 0.78, blue: 0.50, alpha: 1).setFill()
        NSBezierPath(ovalIn: NSMakeRect(592, 49, 60, 60)).fill()
        for (color, points) in [
            (NSColor(srgbRed: 0.32, green: 0.51, blue: 0.77, alpha: 1),
             [(343, 0), (469, 79), (502, 52), (549, 94), (648, 33), (749, 104), (800, 70), (800, 0)]),
            (NSColor(srgbRed: 0.19, green: 0.35, blue: 0.63, alpha: 1),
             [(390, 0), (493, 55), (567, 29), (648, 81), (698, 42), (756, 68), (800, 49), (800, 0)]),
            (NSColor(srgbRed: 0.12, green: 0.24, blue: 0.44, alpha: 1),
             [(483, 0), (614, 37), (665, 18), (750, 55), (800, 33), (800, 0)])
        ] {
            let hill = NSBezierPath()
            hill.move(to: .zero)
            for (x, y) in points { hill.line(to: NSMakePoint(CGFloat(x), CGFloat(y))) }
            hill.close()
            color.setFill()
            hill.fill()
        }
    }
}

private final class Page: NSView {
    override func draw(_ dirtyRect: NSRect) {
        mist.setFill()
        bounds.fill()
    }
}

private final class Ledger: NSObject, NSApplicationDelegate {
    private let content = Page(frame: NSMakeRect(0, 0, 800, 468))
    private let amount = NSTextField(string: "")
    private let nights = NSTextField(string: "")
    private let includeTax = NSButton(checkboxWithTitle: "Include tax", target: nil, action: nil)
    private var window: NSWindow!
    private var subtotal: NSTextField!
    private var tax: NSTextField!
    private var total: NSTextField!
    private var status: NSTextField!

    func applicationDidFinishLaunching(_ note: Notification) {
        window = NSWindow(contentRect: content.frame, styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.title = "Trip Ledger"
        window.appearance = NSAppearance(named: .aqua)
        window.backgroundColor = mist
        window.contentView = content

        let header = Horizon(frame: NSMakeRect(0, 340, 800, 128))
        content.addSubview(header)
        label(header, "Trip Ledger", NSMakeRect(30, 53, 350, 47), 34, .bold, .white)
        label(header, "Plan your accommodation budget", NSMakeRect(31, 29, 342, 25), 16, .medium, mist)

        let left = panel(NSMakeRect(26, 26, 394, 288), "Stay details", .white)
        label(left, "Stay details", NSMakeRect(21, 233, 350, 30), 21, .semibold)
        label(left, "Amount", NSMakeRect(22, 185, 196, 24), 15, .medium)
        label(left, "Nights", NSMakeRect(245, 185, 126, 24), 15, .medium)
        field(amount, "Amount", "USD per night", NSMakeRect(22, 148, 208, 31), left)
        field(nights, "Nights", "1–365", NSMakeRect(245, 148, 126, 31), left)
        includeTax.frame = NSMakeRect(22, 94, 170, 28)
        includeTax.font = .systemFont(ofSize: 15)
        includeTax.setAccessibilityLabel("Include tax")
        left.addSubview(includeTax)
        label(left, "12%", NSMakeRect(269, 95, 100, 24), 15, .semibold, slate).alignment = .right
        let calculate = NSButton(title: "Calculate", target: self, action: #selector(compute))
        calculate.controlSize = .large
        calculate.bezelStyle = .rounded
        calculate.bezelColor = blue
        calculate.font = .systemFont(ofSize: 16, weight: .semibold)
        calculate.setAccessibilityLabel("Calculate")
        calculate.frame = NSMakeRect(19, 25, 355, 44)
        left.addSubview(calculate)

        let right = panel(NSMakeRect(438, 26, 336, 288), "Estimate", .white)
        label(right, "Estimate", NSMakeRect(21, 233, 285, 30), 21, .semibold)
        label(right, "Room", NSMakeRect(22, 187, 98, 24), 15, .regular, slate)
        label(right, "Tax", NSMakeRect(22, 154, 98, 24), 15, .regular, slate)
        subtotal = label(right, "—", NSMakeRect(96, 187, 216, 24), 15, .medium)
        tax = label(right, "—", NSMakeRect(96, 154, 216, 24), 15, .medium)
        subtotal.alignment = .right
        tax.alignment = .right
        subtotal.setAccessibilityLabel("Room subtotal")
        tax.setAccessibilityLabel("Tax amount")
        let divider = NSBox(frame: NSMakeRect(23, 131, 290, 1))
        divider.boxType = .separator
        right.addSubview(divider)
        label(right, "Stay total", NSMakeRect(22, 93, 292, 25), 15, .medium, slate)
        total = label(right, "USD 0.00", NSMakeRect(20, 47, 295, 45), 30, .bold, blue)
        total.setAccessibilityLabel("Total")
        status = label(right, "Enter a rate and length of stay.", NSMakeRect(22, 15, 295, 25), 13, .regular, slate)
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    private func panel(_ frame: NSRect, _ title: String, _ color: NSColor) -> NSView {
        let box = NSBox(frame: frame)
        box.boxType = .custom
        box.titlePosition = .noTitle
        box.setAccessibilityLabel(title)
        box.fillColor = color
        box.borderColor = NSColor.black.withAlphaComponent(0.08)
        box.borderWidth = 1
        box.cornerRadius = 18
        box.contentViewMargins = .zero
        content.addSubview(box)
        return box.contentView!
    }

    private func field(_ input: NSTextField, _ name: String, _ hint: String,
                       _ frame: NSRect, _ panel: NSView) {
        input.controlSize = .large
        input.bezelStyle = .roundedBezel
        input.font = .monospacedDigitSystemFont(ofSize: 17, weight: .medium)
        input.textColor = navy
        input.frame = frame
        input.placeholderString = hint
        input.maximumNumberOfLines = 1
        input.setAccessibilityLabel(name)
        panel.addSubview(input)
    }

    @discardableResult
    private func label(_ parent: NSView, _ text: String, _ frame: NSRect, _ size: CGFloat,
                       _ weight: NSFont.Weight, _ color: NSColor = navy) -> NSTextField {
        let view = NSTextField(labelWithString: text)
        view.frame = frame
        view.font = .monospacedDigitSystemFont(ofSize: size, weight: weight)
        view.textColor = color
        parent.addSubview(view)
        return view
    }

    // Parse and round in integer cents so fractional tax is deterministic.
    private func cents(_ text: String) -> Int? {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), (1...5).contains(parts[0].count),
              parts[0].allSatisfy({ $0.isASCII && $0.isNumber }),
              let dollars = Int(parts[0]) else { return nil }
        if parts.count == 1 { return dollars * 100 }
        guard (1...2).contains(parts[1].count), parts[1].allSatisfy({ $0.isASCII && $0.isNumber }),
              let fraction = Int(parts[1]) else { return nil }
        return dollars * 100 + fraction * (parts[1].count == 1 ? 10 : 1)
    }

    private func money(_ cents: Int) -> String {
        return "USD \(cents / 100)." + String(format: "%02d", cents % 100)
    }

    @objc private func compute() {
        let rateText = amount.stringValue.trimmingCharacters(in: .whitespaces)
        let stayText = nights.stringValue.trimmingCharacters(in: .whitespaces)
        guard let rate = cents(rateText), rate > 0,
              stayText.allSatisfy({ $0.isASCII && $0.isNumber }),
              let days = Int(stayText), (1...365).contains(days) else {
            subtotal.stringValue = "—"
            tax.stringValue = "—"
            total.stringValue = "—"
            status.textColor = .systemRed
            status.stringValue = "Use a positive USD rate and 1–365 nights."
            return
        }
        let base = rate * days
        let fees = includeTax.state == .on ? (base * 12 + 50) / 100 : 0
        subtotal.stringValue = money(base)
        tax.stringValue = money(fees)
        total.stringValue = money(base + fees)
        total.font = .monospacedDigitSystemFont(ofSize: total.stringValue.count > 13 ? 23 : 30, weight: .bold)
        status.textColor = slate
        status.stringValue = "\(days) " + (days == 1 ? "night" : "nights") + " at " + money(rate) + " per night"
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
private let delegate = Ledger()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
