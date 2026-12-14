// Reads back the QR codes web/test/qr-test.mjs wrote, with macOS's own reader (Core Image).
import CoreImage
import Foundation

let dir = CommandLine.arguments[1]
let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
var failed = 0
for i in 0..<100 {
    let png = URL(fileURLWithPath: "\(dir)/\(i).png")
    guard let image = CIImage(contentsOf: png),
          let expected = try? String(contentsOfFile: "\(dir)/\(i).txt", encoding: .utf8) else { break }
    let read = (detector.features(in: image).first as? CIQRCodeFeature)?.messageString
    if read != expected { failed += 1 }
    print(i, read == expected ? "ok" : "FAILED (read \(read ?? "nothing"))")
}
exit(failed == 0 ? 0 : 1)
