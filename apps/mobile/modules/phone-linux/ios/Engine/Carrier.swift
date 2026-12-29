import Foundation
import Network

/// Makes Linux's servers reachable in the app at the numbers they have in Linux: 127.0.0.1:3000 here
/// is 127.0.0.1:3000 there. The app listens; for each connection it asks Linux to dial back with a
/// key made for that one. iOS ends an app's listeners while it sleeps, so they are made again after.
final class Carrier {
  private let queue: DispatchQueue
  /// (server's port, the app's port to dial, key)
  private let ask: (Int, Int, String) -> Void
  private var hub: NWListener?
  private var hubPort: Int?
  private var listeners: [Int: NWListener] = [:]
  private var wanted: [Int] = []
  private var pending: [String: NWConnection] = [:]

  init(queue: DispatchQueue, ask: @escaping (Int, Int, String) -> Void) {
    self.queue = queue
    self.ask = ask
  }

  func serve(_ ports: [Int]) {
    wanted = ports
    if hub == nil { openHub() }
    for (port, listener) in listeners where !ports.contains(port) {
      listener.cancel()
      listeners[port] = nil
    }
    for port in ports where listeners[port] == nil { listen(port) }
  }

  func close() {
    wanted = []
    hub?.cancel()
    hub = nil
    hubPort = nil
    listeners.values.forEach { $0.cancel() }
    listeners = [:]
    pending.values.forEach { $0.cancel() }
    pending = [:]
  }

  /// After the app slept.
  func renew() {
    let ports = wanted
    close()
    serve(ports)
  }

  private func make(_ port: Int) -> NWListener? {
    guard let at = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else { return nil }
    let options = NWParameters.tcp
    options.allowLocalEndpointReuse = true
    options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: at)
    return try? NWListener(using: options)
  }

  private func openHub() {
    guard let listener = make(0) else { return }
    hub = listener
    listener.stateUpdateHandler = { [weak self, weak listener] state in
      guard let self, let listener, self.hub === listener else { return }
      switch state {
      case .ready: self.hubPort = listener.port.map { Int($0.rawValue) }
      case .failed: self.hub = nil
      default: break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in self?.returned(connection) }
    listener.start(queue: queue)
  }

  private func listen(_ port: Int) {
    guard let listener = make(port) else { return }
    listeners[port] = listener
    listener.stateUpdateHandler = { [weak self, weak listener] state in
      guard let self, let listener, case .failed = state, self.listeners[port] === listener else { return }
      self.listeners[port] = nil
      // Taken for the moment, by the listener this one replaces for example.
      self.queue.asyncAfter(deadline: .now() + 1) {
        if self.wanted.contains(port), self.listeners[port] == nil { self.listen(port) }
      }
    }
    listener.newConnectionHandler = { [weak self] connection in self?.accepted(connection, port) }
    listener.start(queue: queue)
  }

  private func accepted(_ connection: NWConnection, _ port: Int) {
    guard let hubPort else { return connection.cancel() }
    let key = (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    pending[key] = connection
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      switch state {
      case .failed, .cancelled:
        self?.pending[key] = nil
        connection?.stateUpdateHandler = nil
      default: break
      }
    }
    connection.start(queue: queue)
    ask(port, hubPort, key)
    queue.asyncAfter(deadline: .now() + 20) { [weak self] in
      self?.pending.removeValue(forKey: key)?.cancel()
    }
  }

  private func returned(_ connection: NWConnection) {
    connection.start(queue: queue)
    readKey(connection, Data())
  }

  /// 32 letters and a line end.
  private func readKey(_ connection: NWConnection, _ head: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 33 - head.count) { [weak self] data, _, done, error in
      guard let self, let data, error == nil, !done else { return connection.cancel() }
      let all = head + data
      guard all.count == 33 else { return self.readKey(connection, all) }
      let key = String(decoding: all.prefix(32), as: UTF8.self)
      guard let outer = self.pending.removeValue(forKey: key) else { return connection.cancel() }
      self.pump(outer, connection)
      self.pump(connection, outer)
    }
  }

  private func pump(_ from: NWConnection, _ to: NWConnection) {
    from.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [weak self] data, _, done, error in
      if let data, !data.isEmpty {
        to.send(content: data, completion: .contentProcessed { failed in
          if failed != nil || error != nil {
            from.cancel()
            to.cancel()
          } else if done {
            to.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
          } else {
            self?.pump(from, to)
          }
        })
      } else if done, error == nil {
        // One side is finished; the other may still have something to say.
        to.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
      } else {
        from.cancel()
        to.cancel()
      }
    }
  }
}
