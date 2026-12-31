import AppKit
import ApplicationServices
import Foundation

signal(SIGPIPE, SIG_IGN)

// The only target is a new instance launched from the reviewed application
// bundle. No system-wide element, simulated key event or pasteboard is used.
enum Failure: String, Error {
  case permission, bundle, running, launch, session, window, protected, limit, read, control,
    action, input
}

func reply(_ payload: [String: Any]) throws {
  var data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  data.append(10)
  try FileHandle.standardOutput.write(contentsOf: data)
}

func pause(_ seconds: Double) {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end { _ = RunLoop.current.run(mode: .default, before: end) }
}
func get(_ item: AXUIElement, _ key: String) -> AnyObject? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(item, key as CFString, &value) == .success else { return nil }
  return value
}
func string(_ item: AXUIElement, _ key: String) -> String {
  guard let text = get(item, key) as? String else { return "" }
  return text.trimmingCharacters(in: .whitespacesAndNewlines)
}
func children(_ e: AXUIElement, _ key: String = "AXChildren") -> [AXUIElement] {
  return get(e, key) as? [AXUIElement] ?? []
}
func writable(_ el: AXUIElement) -> Bool {
  var result: DarwinBoolean = false
  return AXUIElementIsAttributeSettable(el, "AXValue" as CFString, &result) == .success
    && result.boolValue
}
func pressable(_ el: AXUIElement) -> Bool {
  var names: CFArray?
  return AXUIElementCopyActionNames(el, &names) == .success
    && ((names as? [String]) ?? []).contains("AXPress")
}
func checkOwner(_ el: AXUIElement, _ owner: pid_t) throws {
  var pid: pid_t = 0
  guard AXUIElementGetPid(el, &pid) == .success && pid == owner else { throw Failure.session }
}
func nameOf(_ e: AXUIElement, _ pid: pid_t) throws -> String {
  for key in ["AXTitle", "AXDescription"] {
    let value = string(e, key)
    if !value.isEmpty { return value }
  }
  if let title = get(e, "AXTitleUIElement"), CFGetTypeID(title) == AXUIElementGetTypeID() {
    let label = title as! AXUIElement
    try checkOwner(label, pid)
    if string(label, "AXRole") == "AXStaticText" {
      let name = string(label, "AXValue")
      if !name.isEmpty { return name }
    }
  }
  return string(e, "AXPlaceholderValue")
}
struct Target {
  let node: AXUIElement
  let description: [String: Any]
}
struct Snapshot {
  let window: AXUIElement
  let title: String
  var targets: [Target] = []
  var lines: [String] = []
  var payload: [String: Any] {
    return ["title": title, "controls": targets.map { $0.description }, "lines": lines]
  }
}
final class Session {
  let app: NSRunningApplication
  let root: AXUIElement
  let url: URL
  let bundleID: String
  let executable: URL
  var originalWindow: AXUIElement?
  init(_ url: URL, _ home: String) throws {
    guard AXIsProcessTrusted() else { throw Failure.permission }
    guard let bundle = Bundle(url: url), let identifier = bundle.bundleIdentifier,
      !identifier.isEmpty,
      let binary = bundle.executableURL?.resolvingSymlinksInPath(),
      binary.deletingLastPathComponent().path == url.appendingPathComponent("Contents/MacOS").path,
      bundle.object(forInfoDictionaryKey: "CFBundlePackageType") as? String == "APPL"
    else { throw Failure.bundle }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty else {
      throw Failure.running
    }
    let config = NSWorkspace.OpenConfiguration()
    config.createsNewApplicationInstance = true
    config.addsToRecentItems = false
    config.activates = false
    config.promptsUserIfNeeded = false
    config.arguments = ["-ApplePersistenceIgnoreState", "YES", "-NSQuitAlwaysKeepsWindows", "NO"]
    config.environment = ["HOME": home, "CFFIXED_USER_HOME": home, "TMPDIR": home + "/"]
    var opened: NSRunningApplication?
    var done = false
    let started = Date()
    NSWorkspace.shared.openApplication(at: url, configuration: config) { fresh, _ in
      opened = fresh
      done = true
    }
    while !done && Date().timeIntervalSince(started) < 10 { pause(0.03) }
    guard let fresh = opened, fresh.processIdentifier > 0,
      fresh.bundleIdentifier == identifier,
      fresh.executableURL?.resolvingSymlinksInPath().path == binary.path,
      fresh.bundleURL?.resolvingSymlinksInPath().path == url.path,
      let date = fresh.launchDate, date.timeIntervalSince(started) >= -0.15
    else { throw Failure.launch }
    app = fresh
    bundleID = identifier
    executable = binary
    self.url = url
    root = AXUIElementCreateApplication(fresh.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 1.25)
  }
  func verify() throws {
    guard !app.isTerminated,
      let live = NSRunningApplication(processIdentifier: app.processIdentifier), live == app,
      live.bundleIdentifier == bundleID,
      live.executableURL?.resolvingSymlinksInPath().path == executable.path
    else { throw Failure.session }
  }
  func finish() {
    // Only the launch service handle we own may receive this polite quit.
    // A transient failure reading app metadata must not skip cleanup.
    guard !app.isTerminated else { return }
    _ = app.terminate()
    let deadline = Date().addingTimeInterval(3)
    while !app.isTerminated && Date() < deadline { pause(0.04) }
  }
  func inspect() throws -> Snapshot {
    try verify()
    let windows = children(root, "AXWindows")
    guard windows.count == 1, let window = windows.first else { throw Failure.window }
    try checkOwner(window, app.processIdentifier)
    if let first = originalWindow, !CFEqual(first, window) { throw Failure.window }
    guard string(window, "AXRole") == "AXWindow",
      ["AXStandardWindow", ""].contains(string(window, "AXSubrole")),
      (get(window, "AXMinimized") as? Bool) != true,
      (get(window, "AXModal") as? Bool) != true
    else { throw Failure.window }
    var view = Snapshot(window: window, title: string(window, "AXTitle"))
    var count = 0
    var length = 0
    func add(_ line: String) throws {
      if line.isEmpty { return }
      length += line.utf8.count
      guard length <= 16384, view.lines.count < 180 else { throw Failure.limit }
      view.lines.append(line)
    }
    func visit(_ el: AXUIElement, _ path: [Int]) throws {
      count += 1
      guard count <= 480, path.count <= 18 else { throw Failure.limit }
      try checkOwner(el, app.processIdentifier)
      let role = string(el, "AXRole")
      let sub = string(el, "AXSubrole")
      if ["AXSheet", "AXDialog", "AXSystemDialog", "AXPopover", "AXDrawer", "AXWebArea"].contains(
        role)
      {
        throw Failure.window
      }
      if sub == "AXSecureTextField" || (get(el, "AXProtectedContent") as? Bool) == true {
        throw Failure.protected
      }
      if ["AXToolbar", "AXMenu", "AXMenuBar", "AXLink", "AXScrollBar"].contains(role)
        || [
          "AXCloseButton", "AXZoomButton", "AXMinimizeButton", "AXFullScreenButton",
          "AXToolbarButton",
        ].contains(sub) || get(el, "AXHidden") as? Bool == true
      {
        return
      }
      let raw = string(el, "AXIdentifier")
      let id =
        raw.range(of: "^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$", options: .regularExpression) != nil
        ? raw : ""
      if role == "AXStaticText" {
        let label = string(el, "AXDescription")
        let v = string(el, "AXValue")
        let name = label.isEmpty ? id : label
        if v.isEmpty || v == name {
          try add(name.isEmpty ? string(el, "AXTitle") : name)
        } else {
          try add(name.isEmpty ? v : name + " = " + v)
        }
        return
      }
      var kind = ""
      switch role {
      case "AXTextField", "AXTextArea":
        if writable(el) {
          kind = role == "AXTextArea" ? "multiline" : "text"
        } else {
          try add(string(el, "AXValue"))
          return
        }
      case "AXCheckBox", "AXRadioButton", "AXButton":
        if pressable(el) {
          kind = role == "AXCheckBox" ? "check" : role == "AXRadioButton" ? "radio" : "press"
        }
      case "AXSlider":
        if writable(el) { kind = "range" }
      default: break
      }
      if !kind.isEmpty {
        var label = try nameOf(el, app.processIdentifier)
        if label.isEmpty { label = id }
        guard !label.isEmpty, label.utf16.count <= 120,
          label.rangeOfCharacter(from: .controlCharacters) == nil
        else { return }
        let enabled = (get(el, "AXEnabled") as? Bool) ?? false
        var info: [String: Any] = [
          "kind": kind, "role": role, "label": label, "identifier": id, "path": path,
          "disabled": !enabled,
        ]
        if kind == "text" || kind == "multiline" {
          guard let text = get(el, "AXValue") as? String, text.utf16.count <= 4096 else { return }
          info["value"] = text
          length += text.utf8.count
        } else if kind == "check" || kind == "radio" {
          guard let val = get(el, "AXValue") as? NSNumber, [0, 1].contains(val.intValue) else {
            return
          }
          info["value"] = val.boolValue
        } else if kind == "range" {
          guard let value = get(el, "AXValue") as? NSNumber,
            let low = get(el, "AXMinValue") as? NSNumber,
            let high = get(el, "AXMaxValue") as? NSNumber, low.doubleValue < high.doubleValue,
            value.doubleValue.isFinite, low.doubleValue.isFinite, high.doubleValue.isFinite
          else { return }
          info["value"] = value.stringValue
          info["min"] = low.doubleValue
          info["max"] = high.doubleValue
        }
        guard length <= 16384, view.targets.count < 64 else { throw Failure.limit }
        view.targets.append(Target(node: el, description: info))
        return
      }
      for (index, child) in children(el).enumerated() { try visit(child, path + [index]) }
    }
    try visit(window, [])
    guard view.title.utf16.count <= 240 else { throw Failure.limit }
    return view
  }
  func begin() throws -> Snapshot {
    let deadline = Date().addingTimeInterval(7)
    while Date() < deadline {
      guard !app.isTerminated else { throw Failure.session }
      if app.isFinishedLaunching && !children(root, "AXWindows").isEmpty {
        pause(0.17)
        let view = try inspect()
        if !view.targets.isEmpty || !view.lines.isEmpty {
          originalWindow = view.window
          return view
        }
      }
      pause(0.09)
    }
    throw Failure.window
  }
  func act(_ msg: [String: Any], _ view: Snapshot) throws {
    guard let before = msg["target"] as? [String: Any], let key = before["label"] as? String else {
      throw Failure.input
    }
    let matches = view.targets.filter { $0.description["label"] as? String == key }
    guard matches.count == 1, let item = matches.first,
      (item.description as NSDictionary).isEqual(to: before),
      before["disabled"] as? Bool == false, let kind = before["kind"] as? String
    else { throw Failure.control }
    try verify()
    try checkOwner(item.node, app.processIdentifier)
    let status: AXError
    if kind == "text" || kind == "multiline" {
      guard let text = msg["value"] as? String, text.utf16.count <= 512, writable(item.node) else {
        throw Failure.input
      }
      var canFocus: DarwinBoolean = false
      if AXUIElementIsAttributeSettable(item.node, "AXFocused" as CFString, &canFocus) == .success
        && canFocus.boolValue
      {
        guard
          AXUIElementSetAttributeValue(item.node, "AXFocused" as CFString, kCFBooleanTrue)
            == .success
        else { throw Failure.action }
        try checkOwner(item.node, app.processIdentifier)
      }
      status = AXUIElementSetAttributeValue(item.node, "AXValue" as CFString, text as CFString)
    } else if kind == "range" {
      guard let val = msg["value"] as? NSNumber, let low = before["min"] as? NSNumber,
        let high = before["max"] as? NSNumber, val.doubleValue >= low.doubleValue,
        val.doubleValue <= high.doubleValue, writable(item.node)
      else { throw Failure.input }
      status = AXUIElementSetAttributeValue(item.node, "AXValue" as CFString, val)
    } else {
      guard pressable(item.node) else { throw Failure.control }
      status = AXUIElementPerformAction(item.node, "AXPress" as CFString)
    }
    guard status == .success else { throw Failure.action }
    pause(0.08)
  }
}

func run() throws {
  guard CommandLine.arguments.count == 3 else { throw Failure.input }
  let url = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    .resolvingSymlinksInPath()
  let session = try Session(url, CommandLine.arguments[2])
  defer { session.finish() }
  let start = try session.begin()
  try reply(["bundle": session.bundleID, "view": start.payload])
  while let line = readLine() {
    guard line.utf8.count <= 65536,
      let req = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    else { throw Failure.input }
    let view = try session.inspect()
    if req["target"] != nil {
      try session.act(req, view)
      try reply(["view": try session.inspect().payload])
    } else {
      try reply(["view": view.payload])
    }
  }
}
do { try run() } catch let failure as Failure {
  try? reply(["error": "DESKTOP_" + failure.rawValue.uppercased()])
} catch { try? reply(["error": "DESKTOP_SESSION"]) }
