import Foundation

#if compiler(>=6.2)
import AVFoundation
import Speech

private struct DictationError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

private let outputLock = NSLock()

private func emit(_ event: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: event) else { return }
  data.append(10)
  outputLock.withLock { FileHandle.standardOutput.write(data) }
}

@available(macOS 26, *)
private final class AudioInput: @unchecked Sendable {
  private let converter: AVAudioConverter
  private let outputFormat: AVAudioFormat
  private let continuation: AsyncStream<AnalyzerInput>.Continuation

  init?(
    inputFormat: AVAudioFormat,
    outputFormat: AVAudioFormat,
    continuation: AsyncStream<AnalyzerInput>.Continuation
  ) {
    guard let converter = AVAudioConverter(from: inputFormat, to: outputFormat) else { return nil }
    self.converter = converter
    self.outputFormat = outputFormat
    self.continuation = continuation
  }

  // AVAudioEngine calls this tap serially.
  func receive(_ buffer: AVAudioPCMBuffer) {
    let capacity = AVAudioFrameCount(
      ceil(Double(buffer.frameLength) * outputFormat.sampleRate / buffer.format.sampleRate)
    )
    guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
    var provided = false
    let result = converter.convert(to: output, error: nil) { _, status in
      if provided {
        status.pointee = .noDataNow
        return nil
      }
      provided = true
      status.pointee = .haveData
      return buffer
    }
    if result != .error, output.frameLength > 0 {
      continuation.yield(AnalyzerInput(buffer: output))
    }

    if let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 {
      let count = Int(buffer.frameLength)
      let sum = (0..<count).reduce(Float.zero) { $0 + channel[$1] * channel[$1] }
      let rms = sqrt(sum / Float(count))
      let level = max(0, min(1, (20 * log10(max(rms, 0.0001)) + 55) / 45))
      emit(["type": "level", "value": level])
    }
  }
}

@available(macOS 26, *)
private func prepareTranscriber() async throws -> DictationTranscriber {
  guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current) else {
    throw DictationError(message: "Apple dictation doesn’t support your current language.")
  }
  let transcriber = DictationTranscriber(locale: locale, preset: .progressiveShortDictation)
  if let installation = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    emit(["type": "preparing"])
    try await installation.downloadAndInstall()
  }
  return transcriber
}

@available(macOS 26, *)
private func forwardText(from transcriber: DictationTranscriber) async throws {
  var committed = ""
  for try await result in transcriber.results {
    let phrase = String(result.text.characters)
    let draft = committed + phrase
    if result.isFinal { committed = draft }
    emit(["type": "text", "value": draft])
  }
}

@available(macOS 26, *)
private func dictate() async throws {
  let transcriber = try await prepareTranscriber()
  let engine = AVAudioEngine()
  let microphone = engine.inputNode
  let inputFormat = microphone.outputFormat(forBus: 0)
  guard inputFormat.channelCount > 0, inputFormat.sampleRate > 0,
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(
      compatibleWith: [transcriber], considering: inputFormat
    )
  else { throw DictationError(message: "Couldn’t open the microphone for dictation.") }
  let audio = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(100))
  guard let input = AudioInput(
    inputFormat: inputFormat, outputFormat: format, continuation: audio.continuation
  ) else { throw DictationError(message: "The microphone’s audio format couldn’t be read.") }

  let analyzer = SpeechAnalyzer(modules: [transcriber])
  try await analyzer.prepareToAnalyze(in: format)
  try await analyzer.start(inputSequence: audio.stream)
  let transcription = Task { try await forwardText(from: transcriber) }

  microphone.installTap(onBus: 0, bufferSize: 2048, format: inputFormat) { buffer, _ in
    input.receive(buffer)
  }
  do {
    try engine.start()
  } catch {
    microphone.removeTap(onBus: 0)
    audio.continuation.finish()
    await analyzer.cancelAndFinishNow()
    throw error
  }
  emit(["type": "recording"])
  await withCheckedContinuation { continuation in
    DispatchQueue.global(qos: .userInitiated).async {
      // Closing stdin requests a clean stop. The app terminates this process on Cancel.
      _ = readLine()
      continuation.resume()
    }
  }
  engine.stop()
  microphone.removeTap(onBus: 0)
  audio.continuation.finish()
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  try await transcription.value
}
#endif

@main
struct DictationHelper {
  static func main() async {
    #if compiler(>=6.2)
    if #available(macOS 26, *) {
      if CommandLine.arguments.dropFirst().first == "--check" { return }
      do {
        try await dictate()
        emit(["type": "done"])
      } catch {
        emit(["type": "error", "message": error.localizedDescription])
      }
      return
    }
    #endif
    if CommandLine.arguments.dropFirst().first == "--check" { exit(1) }
    FileHandle.standardOutput.write(Data("{\"type\":\"error\",\"message\":\"Dictation requires macOS 26 or later.\"}\n".utf8))
  }
}
