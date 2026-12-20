import CoreGraphics
import CoreImage
import Foundation

struct QRMatrix {
    let size: Int
    let bits: [Bool]
    func at(_ x: Int, _ y: Int) -> Bool { bits[y * size + x] }
}

enum QRCode {
    /// The QR code as a grid of modules (true = dark), so it can be drawn pixel-exact.
    static func make(_ text: String) -> QRMatrix? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let image = filter.outputImage else { return nil }
        let extent = image.extent.integral
        let w = Int(extent.width), h = Int(extent.height)
        guard w > 0, w == h, let cg = CIContext().createCGImage(image, from: extent) else { return nil }

        var buf = [UInt8](repeating: 255, count: w * h)
        let ok = buf.withUnsafeMutableBytes { ptr -> Bool in
            guard let ctx = CGContext(data: ptr.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                      bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            ctx.interpolationQuality = .none
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard ok else { return nil }
        return QRMatrix(size: w, bits: buf.map { $0 < 128 })
    }
}
