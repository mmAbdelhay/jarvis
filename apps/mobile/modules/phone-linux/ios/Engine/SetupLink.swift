import CryptoKit
import Foundation
import Network

/// The Mac at the other end of Apple's connection to this device (packages/desktop/src/apple-device/
/// link.ts). The Mac first leaves a key made for one connection in this app's own folder, which only
/// a Mac the person trusts and that signed this app can do. The app listens while there is one, and
/// whoever connects has to say it first.
///
/// Then the same bytes as on Android's cable: one of type, four of length, JSON or a file's next part.
final class SetupLink {
  static let port: NWEndpoint.Port = 7729
  private static let maxJson = 65_536
  private static let maxData = 262_144
  /// A key nobody used by then is not used at all.
  private static let keyLasts: TimeInterval = 10 * 60

  let queue = DispatchQueue(label: "dev.jarvis.phone-linux.setup")
  /// kind to value: "open", "message" (JSON), "copied" (bytes so far), "file" (path), "closed".
  var listener: ((String, Any?) -> Void)?
  private let folder: URL
  private var key: String?
  private var server: NWListener?
  private var open: NWConnection?
  private var file: SetupFile?
  private var toldAt = Date.distantPast

  init(folder: URL) { self.folder = folder }

  /// Starts listening when the Mac left a key. True while a Mac is there. On `queue`.
  func look() -> Bool {
    let left = folder.appendingPathComponent("key")
    let when = (try? FileManager.default.attributesOfItem(atPath: left.path)[.modificationDate]) as? Date
    if let when, let text = try? String(contentsOf: left, encoding: .utf8) {
      try? FileManager.default.removeItem(at: left)
      let word = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if abs(when.timeIntervalSinceNow) < Self.keyLasts, word.count == 64, word.allSatisfy(\.isHexDigit) {
        // The Mac starts over: what was open before is gone for it.
        end(nil)
        key = word
        listen()
      }
    }
    return open != nil
  }

  private func listen() {
    server?.cancel()
    // A Mac that left without a word is noticed within a minute.
    let tcp = NWProtocolTCP.Options()
    tcp.enableKeepalive = true
    tcp.keepaliveIdle = 20
    tcp.keepaliveInterval = 10
    tcp.keepaliveCount = 3
    let options = NWParameters(tls: nil, tcp: tcp)
    options.allowLocalEndpointReuse = true
    guard let server = try? NWListener(using: options, on: Self.port) else { return }
    self.server = server
    server.newConnectionHandler = { [weak self] in self?.met($0) }
    server.start(queue: queue)
    queue.asyncAfter(deadline: .now() + Self.keyLasts) { [weak self, weak server] in
      guard let self, let server, self.server === server, self.open == nil else { return }
      self.quiet()
    }
  }

  private func quiet() {
    key = nil
    server?.cancel()
    server = nil
  }

  private func met(_ connection: NWConnection) {
    connection.start(queue: queue)
    // Nobody holds the port by saying nothing.
    queue.asyncAfter(deadline: .now() + 10) { [weak self] in
      if self?.open !== connection { connection.cancel() }
    }
    take(connection, 65) { [weak self] said in
      guard let self, let key = self.key, self.open == nil,
        Self.same(said, Data((key + "\n").utf8))
      else { return connection.cancel() }
      // Used once, and nobody else gets in.
      self.quiet()
      self.open = connection
      self.tell("open", nil)
      self.next(connection)
    }
  }

  private static func same(_ one: Data, _ other: Data) -> Bool {
    one.count == other.count && zip(one, other).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }

  private func take(_ connection: NWConnection, _ count: Int, _ then: @escaping (Data) -> Void) {
    connection.receive(minimumIncompleteLength: count, maximumLength: count) { [weak self] data, _, _, _ in
      guard let data, data.count == count else {
        connection.cancel()
        if let self, self.open === connection { self.end(nil) }
        return
      }
      then(data)
    }
  }

  private func next(_ connection: NWConnection) {
    take(connection, 5) { [weak self] header in
      guard let self, self.open === connection else { return }
      let bytes = [UInt8](header)
      let length = bytes[1...4].reduce(0) { $0 << 8 | Int($1) }
      let json = bytes[0] == UInt8(ascii: "J")
      guard json || bytes[0] == UInt8(ascii: "D"), length <= (json ? Self.maxJson : Self.maxData) else {
        return self.end("the laptop sent something unreadable")
      }
      if length == 0 { return self.next(connection) }
      self.take(connection, length) { body in
        guard self.open === connection else { return }
        if json {
          self.tell("message", String(decoding: body, as: UTF8.self))
        } else {
          do { try self.received(body) } catch { return self.end((error as? Failed)?.message ?? "could not write") }
        }
        self.next(connection)
      }
    }
  }

  private func received(_ data: Data) throws {
    guard let file else { throw Failed.invalid("the laptop sent a file nobody asked for") }
    try file.add(data)
    if file.complete {
      self.file = nil
      tell("copied", Double(file.size))
      tell("file", try file.finish().path)
    } else if -toldAt.timeIntervalSinceNow >= 0.25 {
      toldAt = Date()
      tell("copied", Double(file.size))
    }
  }

  private func tell(_ kind: String, _ value: Any?) { listener?(kind, value) }

  private func end(_ reason: String?) {
    guard let current = open else { return }
    open = nil
    current.cancel()
    file?.close()
    file = nil
    tell("closed", reason)
  }

  func say(_ json: String) throws {
    guard let open else { throw Failed.invalid("no laptop is connected") }
    let body = Data(json.utf8)
    guard body.count <= Self.maxJson else { throw Failed.invalid("too long to send") }
    var frame = Data([UInt8(ascii: "J")])
    withUnsafeBytes(of: UInt32(body.count).bigEndian) { frame.append(contentsOf: $0) }
    open.send(content: frame + body, completion: .contentProcessed { _ in })
  }

  private func at(_ sha256: String, _ bytes: Int64) throws -> SetupFile {
    let hash = sha256.lowercased()
    guard hash.count == 64, hash.allSatisfy(\.isHexDigit), bytes > 0 else { throw Failed.invalid("not a file") }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return SetupFile(folder: folder, sha256: hash, bytes: bytes)
  }

  /// Makes ready for a file and answers from which byte. All of it: it is here, see `have`.
  func expect(_ sha256: String, _ bytes: Int64) throws -> Int64 {
    guard open != nil else { throw Failed.invalid("no laptop is connected") }
    let file = try at(sha256, bytes)
    let start = try file.begin()
    if start < bytes { self.file = file } else { file.close() }
    return start
  }

  /// The finished file of that checksum. What a cut-off copy left complete is checked first.
  func have(_ sha256: String, _ bytes: Int64) throws -> String {
    let file = try at(sha256, bytes)
    guard try file.begin() >= bytes else { throw Failed.invalid("the file is not here yet") }
    return try file.finish().path
  }

  func close() { queue.async { self.end(nil) } }

  /// What was copied and is not needed any more.
  func clear() {
    guard file == nil else { return }
    for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
    }
  }
}

/// One archive on its way here. What has arrived stays under a name made of its checksum, so a
/// connection that breaks costs only what was under way.
final class SetupFile {
  private let part: URL
  private let done: URL
  private let sha256: String
  private let bytes: Int64
  private var digest = SHA256()
  private var out: FileHandle?
  private(set) var size: Int64 = 0

  init(folder: URL, sha256: String, bytes: Int64) {
    part = folder.appendingPathComponent("\(sha256).part")
    done = folder.appendingPathComponent("\(sha256).tar.gz")
    self.sha256 = sha256
    self.bytes = bytes
  }

  private static func length(_ file: URL) -> Int64? {
    (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value
  }

  /// Where to go on. Reads what is here, as the checksum is of the whole file.
  func begin() throws -> Int64 {
    if Self.length(done) == bytes { return bytes }
    if let there = Self.length(part), there > bytes { try? FileManager.default.removeItem(at: part) }
    if Self.length(part) == nil { FileManager.default.createFile(atPath: part.path, contents: nil) }
    guard let file = try? FileHandle(forUpdating: part) else { throw Failed.space("could not write to this device") }
    size = 0
    digest = SHA256()
    while let piece = try file.read(upToCount: 1 << 20), !piece.isEmpty {
      digest.update(data: piece)
      size += Int64(piece.count)
    }
    out = file
    return size
  }

  func add(_ data: Data) throws {
    guard let out else { throw Failed.invalid("the laptop sent a file nobody asked for") }
    guard size + Int64(data.count) <= bytes else { throw Failed.invalid("the laptop sent more than it said") }
    do { try out.write(contentsOf: data) } catch { throw Failed.space("no room left on this device") }
    digest.update(data: data)
    size += Int64(data.count)
  }

  var complete: Bool { size == bytes }

  /// The checked file. A wrong one is deleted, so the next try starts over.
  func finish() throws -> URL {
    if Self.length(done) == bytes { return done }
    try? out?.synchronize()
    close()
    guard digest.finalize().map({ String(format: "%02x", $0) }).joined() == sha256 else {
      try? FileManager.default.removeItem(at: part)
      throw Failed.hash()
    }
    try FileManager.default.moveItem(at: part, to: done)
    return done
  }

  func close() {
    try? out?.close()
    out = nil
  }
}
