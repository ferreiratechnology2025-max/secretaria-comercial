import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import pdfParse from "pdf-parse";
import { ConversationAttachment, IncomingAttachment } from "./types";

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 40_000;

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

function xmlText(xml: string): string {
  return decodeXml(
    xml
      .replace(/<w:tab\s*\/?>(?=\S)/g, "\t")
      .replace(/<w:br\s*\/?>(?=\S)/g, "\n")
      .replace(/<row[^>]*>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s+/g, "\n")
      .trim(),
  );
}

function extension(fileName: string | undefined, mimeType: string): string {
  const fromName = fileName ? path.extname(fileName).toLowerCase() : "";
  if (fromName) return fromName;
  const known: Record<string, string> = {
    "text/plain": ".txt",
    "text/csv": ".csv",
    "text/markdown": ".md",
    "application/json": ".json",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  };
  return known[mimeType.toLowerCase()] ?? "";
}

function capText(value: string): string {
  const normalized = value.replace(/\u0000/g, "").trim();
  return normalized.length > MAX_EXTRACTED_CHARS
    ? `${normalized.slice(0, MAX_EXTRACTED_CHARS)}\n[texto extraído truncado por segurança]`
    : normalized;
}

function textFromZip(bytes: Uint8Array, kind: ".docx" | ".xlsx"): string {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  if (kind === ".docx") {
    const document = files["word/document.xml"];
    return document ? capText(xmlText(strFromU8(document))) : "";
  }
  const shared = files["xl/sharedStrings.xml"];
  const sharedValues = shared
    ? [...strFromU8(shared).matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gi)].map((match) => decodeXml(match[1]))
    : [];
  const sheets = names
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort()
    .map((name) => strFromU8(files[name]))
    .map((sheet) => {
      const cells = [...sheet.matchAll(/<c\b[^>]*?(?:t="(.*?)")?[^>]*>\s*<v>([\s\S]*?)<\/v>/gi)];
      return cells
        .map((cell) => {
          const value = decodeXml(cell[2].trim());
          return cell[1] === "s" ? sharedValues[Number(value)] ?? value : value;
        })
        .join("\t");
    });
  return capText(sheets.join("\n"));
}

export async function extractLocalDocument(bytes: Uint8Array, fileName: string | undefined, mimeType: string): Promise<string> {
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error("attachment_too_large");
  const ext = extension(fileName, mimeType);
  if ([".txt", ".csv", ".md", ".json", ".xml", ".html", ".htm"].includes(ext)) {
    return capText(Buffer.from(bytes).toString("utf8"));
  }
  if (ext === ".docx" || ext === ".xlsx") return textFromZip(bytes, ext);
  if (ext === ".pdf") {
    const parsed = await pdfParse(Buffer.from(bytes));
    return capText(parsed.text ?? "");
  }
  throw new Error("document_format_not_supported_for_local_extraction");
}

export async function processIncomingAttachments(
  attachments: IncomingAttachment[] | undefined,
  options: { supportsImages: boolean },
): Promise<ConversationAttachment[]> {
  const processed: ConversationAttachment[] = [];
  for (const attachment of attachments ?? []) {
    const base: ConversationAttachment = {
      kind: attachment.kind,
      mimeType: attachment.mimeType || "application/octet-stream",
      fileName: attachment.fileName,
      byteLength: attachment.data?.byteLength ?? attachment.byteLength,
    };
    try {
      if (attachment.kind === "audio") {
        if (attachment.processingError) base.processingError = attachment.processingError;
        processed.push(base);
        continue;
      }
      if (!attachment.data || attachment.data.byteLength === 0) {
        throw new Error(attachment.processingError ?? "attachment_data_unavailable");
      }
      if (attachment.data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error("attachment_too_large");
      if (attachment.kind === "image") {
        if (!options.supportsImages) throw new Error("image_interpretation_requires_multimodal_configuration");
        base.dataUrl = `data:${base.mimeType};base64,${Buffer.from(attachment.data).toString("base64")}`;
      } else {
        base.extractedText = await extractLocalDocument(attachment.data, attachment.fileName, base.mimeType);
        if (!base.extractedText) base.processingError = "document_has_no_extractable_text";
      }
    } catch (error) {
      base.processingError = error instanceof Error ? error.message : "attachment_processing_failed";
    }
    processed.push(base);
  }
  return processed;
}

export function attachmentMetadata(attachments: ConversationAttachment[]): Record<string, unknown> {
  return {
    attachments: attachments.map((attachment) => ({
      kind: attachment.kind,
      mimeType: attachment.mimeType,
      fileName: attachment.fileName,
      byteLength: attachment.byteLength,
      extracted: Boolean(attachment.extractedText),
      processingError: attachment.processingError,
    })),
  };
}
