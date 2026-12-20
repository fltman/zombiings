import Foundation
import Network

/// Runs inside the app: a tiny HTTP server that hands out the phone controller page, and a
/// WebSocket server that the page then talks to. Everything stays on the home network.
final class ControllerServer {
    let httpPort: UInt16 = 47800
    let wsPort: UInt16 = 47801

    var onMessage: ((Int, String) -> Void)?
    var onDisconnect: ((Int) -> Void)?
    var onError: ((String) -> Void)?

    private var httpListener: NWListener?
    private var wsListener: NWListener?
    private var clients: [Int: NWConnection] = [:]
    private var nextId = 1
    private let queue = DispatchQueue.main
    /// The phone page (phone/controller.html, bundled with the app) with our WebSocket port filled in.
    private lazy var pageData: Data = {
        guard let url = Bundle.main.url(forResource: "controller", withExtension: "html"),
              let html = try? String(contentsOf: url, encoding: .utf8) else {
            return Data("controller.html saknas i appen".utf8)
        }
        return Data(html.replacingOccurrences(of: "__WSPORT__", with: String(wsPort)).utf8)
    }()
    /// The icon the phone shows in its tab and on the home screen.
    private lazy var iconData: Data? = Bundle.main.url(forResource: "icon", withExtension: "png").flatMap { try? Data(contentsOf: $0) }

    func start() throws {
        let http = try NWListener(using: .tcp, on: NWEndpoint.Port(rawValue: httpPort)!)
        http.newConnectionHandler = { [weak self] c in self?.serveHTTP(c) }
        http.stateUpdateHandler = { [weak self] state in
            if case .failed(let e) = state { self?.onError?("HTTP \(e)") }
        }
        http.start(queue: queue)
        httpListener = http

        let params = NWParameters.tcp
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        let wl = try NWListener(using: params, on: NWEndpoint.Port(rawValue: wsPort)!)
        wl.newConnectionHandler = { [weak self] c in self?.accept(c) }
        wl.stateUpdateHandler = { [weak self] state in
            if case .failed(let e) = state { self?.onError?("WS \(e)") }
        }
        wl.start(queue: queue)
        wsListener = wl
    }

    func send(_ text: String, to id: Int) {
        guard let c = clients[id] else { return }
        let data = Data(text.utf8)
        let meta = NWProtocolWebSocket.Metadata(opcode: .text)
        let ctx = NWConnection.ContentContext(identifier: "msg", metadata: [meta])
        c.send(content: data, contentContext: ctx, isComplete: true, completion: .idempotent)
    }

    // MARK: - HTTP

    private func serveHTTP(_ c: NWConnection) {
        c.start(queue: queue)
        var buffer = Data()
        func receive() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, done, error in
                guard let self else { c.cancel(); return }
                if let data { buffer.append(data) }
                if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
                    let head = String(decoding: buffer[..<end.lowerBound], as: UTF8.self)
                    let requestLine = head.components(separatedBy: "\r\n").first ?? ""
                    let parts = requestLine.split(separator: " ")
                    let path = parts.count > 1 ? String(parts[1]) : "/"
                    self.respond(c, path: path)
                } else if done || error != nil || buffer.count > 65536 {
                    c.cancel()
                } else {
                    receive()
                }
            }
        }
        receive()
    }

    private func respond(_ c: NWConnection, path: String) {
        let route = path.split(separator: "?").first.map(String.init) ?? "/"
        let status: String
        let type: String
        let body: Data
        if route == "/" || route == "/m" || route == "/index.html" {
            status = "200 OK"
            type = "text/html; charset=utf-8"
            body = pageData
        } else if route == "/icon.png", let icon = iconData {
            status = "200 OK"
            type = "image/png"
            body = icon
        } else {
            status = "404 Not Found"
            type = "text/plain; charset=utf-8"
            body = Data("Hittades inte".utf8)
        }
        let header = "HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\n"
            + "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
        c.send(content: Data(header.utf8) + body, completion: .contentProcessed { _ in c.cancel() })
    }

    // MARK: - WebSocket

    private func accept(_ c: NWConnection) {
        let id = nextId
        nextId += 1
        clients[id] = c
        c.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed, .cancelled: self?.drop(id)
            default: break
            }
        }
        c.start(queue: queue)
        receive(c, id: id)
    }

    private func receive(_ c: NWConnection, id: Int) {
        c.receiveMessage { [weak self] data, context, _, error in
            guard let self else { return }
            if error != nil {
                self.drop(id)
                c.cancel()
                return
            }
            if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata,
               meta.opcode == .close {
                self.drop(id)
                c.cancel()
                return
            }
            if let data, !data.isEmpty {
                self.onMessage?(id, String(decoding: data, as: UTF8.self))
            } else if data == nil && context == nil {
                self.drop(id)
                c.cancel()
                return
            }
            if self.clients[id] != nil { self.receive(c, id: id) }
        }
    }

    private func drop(_ id: Int) {
        if clients.removeValue(forKey: id) != nil { onDisconnect?(id) }
    }
}

enum NetworkInfo {
    /// The device's IPv4 address on the local network (wifi or ethernet).
    static func localIPv4() -> String? {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }
        var candidates: [(name: String, ip: String)] = []
        for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let flags = Int32(ptr.pointee.ifa_flags)
            guard let addr = ptr.pointee.ifa_addr,
                  addr.pointee.sa_family == UInt8(AF_INET),
                  flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0 else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count),
                              nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(cString: host)
            if ip.hasPrefix("169.254") { continue }
            candidates.append((String(cString: ptr.pointee.ifa_name), ip))
        }
        for preferred in ["en0", "en1"] {
            if let c = candidates.first(where: { $0.name == preferred }) { return c.ip }
        }
        return candidates.first(where: { $0.name.hasPrefix("en") })?.ip ?? candidates.first?.ip
    }
}
