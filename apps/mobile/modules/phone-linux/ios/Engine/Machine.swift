import CrateEngine
import Foundation

/// One run of the virtual computer: made, started, spoken to, stopped, freed. Everything is called
/// and answered on `queue`.
final class Machine {
  struct Options {
    var memoryMiB: Int
    /// Its memory, which iOS keeps when it closes Jarvis.
    var memory: String
    /// Go on from the Linux asleep in that file.
    var goOn: Bool
    var cpus: Int
    var kernel: String
    var initrd: String
    var commandLine: String
    var disks: [(path: String, readOnly: Bool)]
  }

  enum End: Equatable {
    case off
    case killed
    case broken(String)
  }

  private let queue: DispatchQueue
  private var handle: OpaquePointer?
  private var serial: UInt32 = 0
  private var line: UInt32 = 0
  private var waiting = Data()
  private var spoken = Data()
  private var printed = Data()
  private let onLine: (Data) -> Void
  private let onPrinted: (String) -> Void
  private let onAsleep: () -> Void
  private let onEnd: (End) -> Void
  private var ended = false

  init(
    _ options: Options, region: crate_code_region, queue: DispatchQueue,
    onLine: @escaping (Data) -> Void, onPrinted: @escaping (String) -> Void, onAsleep: @escaping () -> Void,
    onEnd: @escaping (End) -> Void
  ) throws {
    self.queue = queue
    self.onLine = onLine
    self.onPrinted = onPrinted
    self.onAsleep = onAsleep
    self.onEnd = onEnd
    guard let config = crate_config_new("virt") else { throw Failed.start("no such machine") }
    defer { crate_config_free(config) }
    func ask(_ status: crate_status) throws {
      if status != CRATE_OK { throw Failed.start(String(cString: crate_last_error())) }
    }
    try ask(crate_config_set_cpu_backend(config, CRATE_CPU_JIT))
    try ask(crate_config_set_cpus(config, UInt32(options.cpus)))
    try ask(crate_config_set_memory(config, UInt64(options.memoryMiB) << 20))
    try ask(crate_config_set_memory_file(config, options.memory, options.goOn))
    if region.size > 0 {
      try ask(crate_config_set_jit_region(config, region.executable, region.writable, region.size))
    }
    try ask(crate_config_set_kernel(config, options.kernel))
    try ask(crate_config_set_initrd(config, options.initrd))
    try ask(crate_config_set_cmdline(config, options.commandLine))
    for disk in options.disks {
      try ask(crate_config_add_disk(config, disk.path, disk.readOnly ? 1 : 0))
    }
    var network: UInt32 = 0
    try ask(crate_config_add_network(config, &network))
    let context = Unmanaged.passUnretained(self).toOpaque()
    var callbacks = crate_console_callbacks()
    callbacks.size = MemoryLayout<crate_console_callbacks>.size
    callbacks.context = context
    callbacks.output = { context, console, bytes, length in
      guard let context, let bytes else { return }
      let machine = Unmanaged<Machine>.fromOpaque(context).takeUnretainedValue()
      let data = Data(bytes: bytes, count: length)
      machine.queue.async { machine.read(console, data) }
    }
    callbacks.input_ready = { context, _ in
      guard let context else { return }
      let machine = Unmanaged<Machine>.fromOpaque(context).takeUnretainedValue()
      machine.queue.async { machine.push() }
    }
    try ask(crate_config_add_console(config, CRATE_CONSOLE_SERIAL, &callbacks, &serial))
    try ask(crate_config_add_console(config, CRATE_CONSOLE_VIRTIO, &callbacks, &line))
    try ask(crate_config_set_state_callback(config, { context, state, reason in
      guard let context else { return }
      let machine = Unmanaged<Machine>.fromOpaque(context).takeUnretainedValue()
      if state == CRATE_STATE_PAUSED { machine.queue.async { if !machine.ended { machine.onAsleep() } } }
      guard state == CRATE_STATE_STOPPED else { return }
      let end: End
      switch reason {
      case CRATE_STOP_ERROR: end = .broken(String(cString: crate_last_error()))
      case CRATE_STOP_KILLED: end = .killed
      default: end = .off
      }
      machine.queue.async { machine.finish(end) }
    }, context))
    var made: OpaquePointer?
    try ask(crate_machine_create(config, &made))
    handle = made
    if crate_machine_start(made) != CRATE_OK {
      let why = String(cString: crate_last_error())
      crate_machine_free(made)
      handle = nil
      throw Failed.start(why)
    }
  }

  func say(_ data: Data) {
    waiting.append(data)
    push()
  }

  /// Any key wakes a Linux that is asleep in memory.
  func wake() {
    guard let handle else { return }
    var byte: UInt8 = 10
    _ = crate_console_write(handle, serial, &byte, 1)
  }

  func kill() {
    if let handle { crate_machine_kill(handle) }
  }

  private func push() {
    guard let handle, !waiting.isEmpty else { return }
    let taken = waiting.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) -> Int in
      guard let base = bytes.bindMemory(to: UInt8.self).baseAddress else { return 0 }
      return crate_console_write(handle, line, base, bytes.count)
    }
    waiting = Data(waiting.dropFirst(taken))
  }

  private func read(_ console: UInt32, _ data: Data) {
    guard !ended else { return }
    if console == line {
      spoken.append(data)
      while let end = spoken.firstIndex(of: 10) {
        let one = Data(spoken[spoken.startIndex..<end])
        spoken = Data(spoken[spoken.index(after: end)...])
        if !one.isEmpty { onLine(one) }
      }
    } else {
      printed.append(data)
      while let end = printed.firstIndex(of: 10) {
        onPrinted(String(decoding: printed[printed.startIndex..<end], as: UTF8.self))
        printed = Data(printed[printed.index(after: end)...])
      }
    }
  }

  private func finish(_ end: End) {
    guard !ended else { return }
    ended = true
    if let handle { crate_machine_free(handle) }
    handle = nil
    onEnd(end)
  }
}
