export type DecodedText = {
  text: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1256" | "windows-1252";
  binary: boolean;
};

function hasBinaryContent(text: string): boolean {
  if (text.includes("\u0000")) return true;
  let control = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) control += 1;
  }
  return text.length > 0 && control / text.length > 0.02;
}

function tryDecode(bytes: Buffer, encoding: string, fatal = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Decodes text-like uploads without depending on the client's declared charset.
 * Supports UTF-8 (with/without BOM), UTF-16 BOMs, Windows-1256 (Arabic) and
 * Windows-1252 (Western European/French) fallbacks.
 */
export function decodeTextBytes(bytes: Buffer): DecodedText {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = tryDecode(bytes.subarray(2), "utf-16be") ?? "";
    return { text, encoding: "utf-16be", binary: hasBinaryContent(text) };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const text = tryDecode(bytes.subarray(2), "utf-16le") ?? "";
    return { text, encoding: "utf-16le", binary: hasBinaryContent(text) };
  }
  const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  const utf8 = tryDecode(body, "utf-8", true);
  if (utf8 !== null) return { text: utf8, encoding: "utf-8", binary: hasBinaryContent(utf8) };

  const cp1256 = tryDecode(bytes, "windows-1256") ?? "";
  const arabicCount = (cp1256.match(/[\u0600-\u06ff]/g) ?? []).length;
  if (arabicCount > 0) return { text: cp1256, encoding: "windows-1256", binary: hasBinaryContent(cp1256) };

  const cp1252 = tryDecode(bytes, "windows-1252") ?? bytes.toString("latin1");
  return { text: cp1252, encoding: "windows-1252", binary: hasBinaryContent(cp1252) };
}
