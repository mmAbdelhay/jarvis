import CryptoKit
import Foundation

/// Brings an image or a pack from an address or a file, and checks that it is the expected one.
final class Archive: NSObject, URLSessionDataDelegate {
  typealias Report = (_ phase: String, _ done: Int64, _ total: Int64) -> Void

  private let lock = NSLock()
  private var cancelled = false
  private var task: URLSessionTask?
  private var output: FileHandle?
  private var hasher = SHA256()
  private var received: Int64 = 0
  private var expected: Int64 = -1
  private var failure: Failed?
  private var report: Report = { _, _, _ in }
  private let finished = DispatchSemaphore(value: 0)
  private var roomFor: (Int64) throws -> Void = { _ in }

  func cancel() {
    lock.lock()
    cancelled = true
    let running = task
    lock.unlock()
    running?.cancel()
  }

  private func check() throws {
    lock.lock()
    defer { lock.unlock() }
    if cancelled { throw Failed.cancelled() }
  }

  /// Leaves the archive at `target`, padded to whole disk blocks, and returns its own size. Blocks.
  func fetch(
    _ source: String, sha256: String, to target: URL,
    roomFor: @escaping (Int64) throws -> Void, report: @escaping Report
  ) throws -> Int64 {
    self.report = report
    self.roomFor = roomFor
    try? FileManager.default.removeItem(at: target)
    guard FileManager.default.createFile(atPath: target.path, contents: nil) else {
      throw Failed.space("could not write to this device")
    }
    let output = try FileHandle(forWritingTo: target)
    self.output = output
    defer { try? output.close() }
    if source.hasPrefix("https://") { try download(source) } else { try copy(source) }
    try check()
    let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
    guard digest == sha256 else { throw Failed.hash() }
    // A disk is read in blocks; the rest of the last one must be there.
    try output.truncate(atOffset: UInt64((received + 4095) / 4096 * 4096))
    return received
  }

  private func copy(_ source: String) throws {
    let file = source.hasPrefix("file://") ? URL(string: source) : URL(fileURLWithPath: source)
    guard let file, let input = try? FileHandle(forReadingFrom: file) else {
      throw Failed.download("the file cannot be read")
    }
    defer { try? input.close() }
    let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int64) ?? nil
    expected = size ?? -1
    try roomFor(max(expected, 0))
    while true {
      try check()
      let more = try autoreleasepool { () -> Bool in
        guard let data = try input.read(upToCount: 1 << 20), !data.isEmpty else { return false }
        try take(data)
        return true
      }
      if !more { break }
    }
  }

  private func take(_ data: Data) throws {
    hasher.update(data: data)
    do { try output?.write(contentsOf: data) } catch { throw Failed.space("this device is full") }
    received += Int64(data.count)
    report("download", received, expected)
  }

  private func download(_ source: String) throws {
    guard let url = URL(string: source) else { throw Failed.invalid("not an address") }
    var request = URLRequest(url: url)
    // The archive as it is, or its hash is another one.
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 60
    configuration.waitsForConnectivity = true
    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let task = session.dataTask(with: request)
    lock.lock()
    self.task = task
    lock.unlock()
    try check()
    task.resume()
    finished.wait()
    try check()
    if let failure { throw failure }
    if expected >= 0, received != expected { throw Failed.download("the download was cut short") }
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard code == 200 else {
      failure = .download("the server answered \(code)")
      return completionHandler(.cancel)
    }
    expected = response.expectedContentLength
    do {
      try roomFor(max(expected, 0))
      completionHandler(.allow)
    } catch {
      failure = error as? Failed
      completionHandler(.cancel)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard failure == nil else { return }
    do { try take(data) } catch {
      failure = error as? Failed
      dataTask.cancel()
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let error, failure == nil { failure = .download(error.localizedDescription) }
    finished.signal()
  }
}
