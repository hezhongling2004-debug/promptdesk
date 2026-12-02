import Foundation
import JavaScriptCore

enum DocumentImport {
    static let wordLimit = 64 * 1024 * 1024
    static let skillLimit = 4 * 1024 * 1024

    static func failure(_ message: String) -> NSError {
        NSError(domain: "PromptDesk.FileImport", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    static func read(_ url: URL, limit: Int) throws -> Data {
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true else { throw failure("请选择普通文件。") }
        guard let size = info.fileSize, size <= limit else { throw failure("所选文件过大。") }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let bytes = try file.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { throw failure("所选文件过大。") }
        return bytes
    }

    static func word(_ input: URL) throws -> String {
        let ext = input.pathExtension.lowercased()
        guard ext == "docx" || ext == "doc" else { throw failure("请选择 .docx 或 .doc 文件。") }
        var data = try read(input, limit: wordLimit)
        if ext == "doc" {
            let temp = FileManager.default.temporaryDirectory.appendingPathComponent("PromptDesk-" + UUID().uuidString)
            try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: false)
            defer { try? FileManager.default.removeItem(at: temp) }
            let source = temp.appendingPathComponent("source.doc")
            let result = temp.appendingPathComponent("source.docx")
            try data.write(to: source)
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/textutil")
            process.arguments = ["-noload", "-convert", "docx", "-output", result.path, source.path]
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw failure("无法读取旧版 .doc。请另存为 .docx 后导入。") }
            data = try read(result, limit: wordLimit)
        }
        guard let script = Bundle.main.url(forResource: "word-reader", withExtension: "cjs"),
              let context = JSContext() else { throw failure("缺少 Word 转换组件。请重新解压安装包。") }
        context.evaluateScript(try String(contentsOf: script, encoding: .utf8))
        let converter = context.objectForKeyedSubscript("PromptDeskWord")?.objectForKeyedSubscript("wordToMarkdown")
        let result = converter?.call(withArguments: [data.base64EncodedString()])
        if let message = result?.objectForKeyedSubscript("error"), !message.isUndefined {
            throw failure(message.toString() ?? "无法转换 Word 文档。")
        }
        guard let value = result?.objectForKeyedSubscript("markdown"), !value.isUndefined,
              let body = value.toString(), !body.isEmpty else { throw failure("无法转换 Word 文档。") }
        return body
    }
}

// Keep a single file as a complete package for the existing validation and update flow.
final class WorkflowImportSource: @unchecked Sendable {
    let directory: URL
    let temporary: Bool

    init(_ url: URL) throws {
        if url.hasDirectoryPath || (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
            temporary = false
            directory = url
            return
        }
        guard url.pathExtension.lowercased() == "md" else { throw DocumentImport.failure("请选择 .md 技能文件或技能文件夹。") }
        let bytes = try DocumentImport.read(url, limit: DocumentImport.skillLimit)
        let target = FileManager.default.temporaryDirectory.appendingPathComponent("PromptDesk-skill-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: false)
        do {
            try bytes.write(to: target.appendingPathComponent("SKILL.md"))
        } catch {
            try? FileManager.default.removeItem(at: target)
            throw error
        }
        temporary = true
        directory = target
    }

    deinit { if temporary { try? FileManager.default.removeItem(at: directory) } }
}
