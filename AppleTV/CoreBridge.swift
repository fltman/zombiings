import CoreGraphics
import Foundation
import JavaScriptCore

/// Runs the shared game core (core.js, the same code as the web version) in JavaScriptCore.
final class CoreBridge {
    private let context: JSContext
    private let host: JSValue
    let width: Int
    let height: Int

    init(platform: String) throws {
        guard let url = Bundle.main.url(forResource: "core", withExtension: "js") else {
            throw BridgeError("core.js saknas i appen")
        }
        let source = try String(contentsOf: url, encoding: .utf8)
        guard let ctx = JSContext() else { throw BridgeError("kunde inte skapa JSContext") }
        ctx.name = "Zombiings"
        ctx.exceptionHandler = { _, exception in
            print("[core] JS-fel:", exception?.toString() ?? "okänt")
        }
        let log: @convention(block) (String) -> Void = { print("[core]", $0) }
        ctx.evaluateScript("var console = { log: function() { nativeLog(Array.prototype.join.call(arguments, ' ')); } };")
        ctx.setObject(log, forKeyedSubscript: "nativeLog" as NSString)
        ctx.evaluateScript(source, withSourceURL: url)
        guard let h = ctx.objectForKeyedSubscript("Zombiings")?.invokeMethod("createHost", withArguments: [platform]),
              h.isObject else {
            throw BridgeError("createHost misslyckades")
        }
        context = ctx
        host = h
        width = Int(h.objectForKeyedSubscript("width").toInt32())
        height = Int(h.objectForKeyedSubscript("height").toInt32())
    }

    func advance(_ steps: Int) {
        host.invokeMethod("advance", withArguments: [steps])
    }

    /// Renders the current screen in the core; returns its pixels (RGBA rows of `width * 4` bytes),
    /// valid until the next call into the core.
    func renderPixels() -> UnsafeRawPointer? {
        guard let array = host.invokeMethod("render", withArguments: []), array.isObject else { return nil }
        let ctx = context.jsGlobalContextRef
        var exception: JSValueRef?
        guard let object = JSValueToObject(ctx, array.jsValueRef, &exception),
              let bytes = JSObjectGetTypedArrayBytesPtr(ctx, object, &exception),
              JSObjectGetTypedArrayByteLength(ctx, object, &exception) == width * height * 4 else { return nil }
        return UnsafeRawPointer(bytes)
    }

    /// Renders the current screen and wraps the pixels in a CGImage.
    func render() -> CGImage? {
        guard let array = host.invokeMethod("render", withArguments: []), array.isObject else { return nil }
        let ctx = context.jsGlobalContextRef
        var exception: JSValueRef?
        guard let object = JSValueToObject(ctx, array.jsValueRef, &exception),
              let bytes = JSObjectGetTypedArrayBytesPtr(ctx, object, &exception) else { return nil }
        let count = JSObjectGetTypedArrayByteLength(ctx, object, &exception)
        guard count == width * height * 4,
              let provider = CGDataProvider(data: Data(bytes: bytes, count: count) as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                       space: CGColorSpaceCreateDeviceRGB(),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    /// Messages the core wants sent to phones: (connection id, JSON text).
    func drainOutbox() -> [(Int, String)] {
        guard let text = host.invokeMethod("drainOutboxJSON", withArguments: [])?.toString(), !text.isEmpty,
              let batch = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [[Any]] else { return [] }
        return batch.compactMap { pair in
            guard pair.count == 2, let id = (pair[0] as? NSNumber)?.intValue, let msg = pair[1] as? String else { return nil }
            return (id, msg)
        }
    }

    func message(from id: Int, text: String) {
        host.invokeMethod("onMessage", withArguments: [id, text])
    }

    func disconnected(_ id: Int) {
        host.invokeMethod("onDisconnect", withArguments: [id])
    }

    func setJoinInfo(url: String, qr: QRMatrix?) {
        let bits = qr.map { $0.bits.map { $0 ? "1" : "0" }.joined() } ?? ""
        host.invokeMethod("setJoinInfo", withArguments: [url, qr?.size ?? 0, bits])
    }

    func setNetworkError(_ message: String?) {
        host.invokeMethod("setNetworkError", withArguments: [message ?? NSNull()])
    }

    /// The sound and music files the core may ask for.
    func audioManifest() -> (sfx: [String], music: [String]) {
        guard let m = host.invokeMethod("audioManifest", withArguments: []) else { return ([], []) }
        let sfx = m.objectForKeyedSubscript("sfx")?.toArray() as? [String] ?? []
        let music = m.objectForKeyedSubscript("music")?.toArray() as? [String] ?? []
        return (sfx, music)
    }

    func drainSounds() -> [String] {
        guard let text = host.invokeMethod("drainSoundsJSON", withArguments: [])?.toString(), !text.isEmpty else { return [] }
        return (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String] ?? []
    }

    func currentMusic() -> String {
        host.invokeMethod("music", withArguments: [])?.toString() ?? ""
    }

    func remoteStart() {
        host.invokeMethod("remoteStart", withArguments: [])
    }

    func remoteAbort() -> Bool {
        host.invokeMethod("remoteAbort", withArguments: [])?.toBool() ?? false
    }
}

struct BridgeError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}
