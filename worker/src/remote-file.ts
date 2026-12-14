import { Buffer } from "node:buffer";
import { createGitBlobFromBase64Chunks } from "./github";

export const MAX_URL_UPLOAD_BYTES = 45 * 1024 * 1024; // Safe under Worker 128MB RAM & GitHub 50MB/100MB limits
const CHUNK_ALIGN_BYTES = 3 * 1024 * 1024; // 3 MiB (divisible by 3 for padding-free base64 concatenation)

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/x-rar-compressed": "rar",
  "application/vnd.rar": "rar",
  "application/x-7z-compressed": "7z",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/markdown": "md",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/mpeg": "mp3",
  "video/mp4": "mp4"
};

export function sanitizeFileName(rawName: string, fallbackExt = "bin"): string {
  const decoded = rawName.trim();
  const dotIdx = decoded.lastIndexOf(".");
  const rawStem = dotIdx > 0 ? decoded.slice(0, dotIdx) : decoded;
  const rawExt = dotIdx > 0 ? decoded.slice(dotIdx + 1) : "";

  const cleanStem = rawStem
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .replace(/^_+|_+$/g, "");

  const cleanExt = rawExt.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 8);
  const stem = cleanStem || "handout";
  const ext = cleanExt || fallbackExt;

  return `${stem.slice(-64)}.${ext}`;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h.startsWith("fe80:") ||
    h.startsWith("fc") ||
    h.startsWith("fd")
  ) {
    return true;
  }

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;

  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function normalizeDownloadUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    if (u.hostname === "drive.google.com") {
      const fileMatch = u.pathname.match(/\/file\/d\/([^/]+)/);
      const id = fileMatch?.[1] || u.searchParams.get("id");
      if (id) {
        return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
          id
        )}&export=download&confirm=t`;
      }
    }
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

function extractFilenameFromHeaders(
  contentDisposition: string | null,
  finalUrl: string,
  mimeType: string
): string {
  let candidate = "";

  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        candidate = decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ""));
      } catch {
        candidate = utf8Match[1].trim();
      }
    } else {
      const basicMatch = contentDisposition.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i);
      candidate = (basicMatch?.[1] || basicMatch?.[2] || "").trim();
    }
  }

  if (!candidate) {
    try {
      const u = new URL(finalUrl);
      const segments = u.pathname.split("/").filter(Boolean);
      const last = segments[segments.length - 1] || "";
      if (last) {
        candidate = decodeURIComponent(last);
      }
    } catch {
      // ignore
    }
  }

  const extFromMime = MIME_TO_EXT[mimeType] || "bin";
  if (!candidate || candidate === "download" || candidate === "uc") {
    return `handout.${extFromMime}`;
  }

  return sanitizeFileName(candidate, extFromMime);
}

export type UrlUploadResult =
  | {
      uploaded: true;
      repoPath: string;
      blobSha: string;
      fileName: string;
      fileSize: number;
    }
  | {
      uploaded: false;
      reason: "INVALID_URL" | "HTML_PAGE" | "TOO_LARGE" | "FETCH_FAILED";
      message: string;
    };

export async function fetchUrlAndCreateGitBlob(
  env: Env,
  rawUrl: string
): Promise<UrlUploadResult> {
  const normalizedUrl = normalizeDownloadUrl(rawUrl);

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return { uploaded: false, reason: "INVALID_URL", message: "آدرس نامعتبر است." };
  }

  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || isPrivateOrLocalHostname(parsed.hostname)) {
    return { uploaded: false, reason: "INVALID_URL", message: "پروتکل یا دامنه مجاز نیست." };
  }

  let response: Response;
  try {
    response = await fetch(normalizedUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; UniversityPortalBot/1.0)"
      }
    });
  } catch (err) {
    return {
      uploaded: false,
      reason: "FETCH_FAILED",
      message: err instanceof Error ? err.message : "خطا در اتصال به لینک"
    };
  }

  if (!response.ok || !response.body) {
    return {
      uploaded: false,
      reason: "FETCH_FAILED",
      message: `پاسخ HTTP ${response.status} از سرور مقصد`
    };
  }

  try {
    const finalParsed = new URL(response.url);
    if (isPrivateOrLocalHostname(finalParsed.hostname)) {
      await response.body.cancel();
      return { uploaded: false, reason: "INVALID_URL", message: "مقصد ریدایرکت مجاز نیست." };
    }
  } catch {
    // ignore
  }

  const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const contentDisposition = response.headers.get("content-disposition");
  const isAttachment = Boolean(contentDisposition && /attachment/i.test(contentDisposition));

  if (contentType === "text/html" && !isAttachment) {
    await response.body.cancel();
    return {
      uploaded: false,
      reason: "HTML_PAGE",
      message: "این لینک به صفحه وب (HTML) اشاره دارد و فایل مستقیم نیست."
    };
  }

  const declaredLen = Number(response.headers.get("content-length") || "0");
  if (declaredLen > MAX_URL_UPLOAD_BYTES) {
    await response.body.cancel();
    return {
      uploaded: false,
      reason: "TOO_LARGE",
      message: "حجم فایل بیش از ۴۵ مگابایت است."
    };
  }

  const reader = response.body.getReader();
  const base64Chunks: string[] = [];
  let bufferParts: Uint8Array[] = [];
  let bufferedBytes = 0;
  let totalBytes = 0;

  const flushChunk = (limit?: number) => {
    const mergeLen = limit ?? bufferedBytes;
    if (mergeLen === 0) return;

    const combined = new Uint8Array(mergeLen);
    let offset = 0;
    const leftover: Uint8Array[] = [];

    for (const part of bufferParts) {
      if (offset >= mergeLen) {
        leftover.push(part);
        continue;
      }
      const remaining = mergeLen - offset;
      if (part.byteLength <= remaining) {
        combined.set(part, offset);
        offset += part.byteLength;
      } else {
        combined.set(part.subarray(0, remaining), offset);
        offset += remaining;
        leftover.push(part.subarray(remaining));
      }
    }

    base64Chunks.push(Buffer.from(combined).toString("base64"));
    bufferParts = leftover;
    bufferedBytes = leftover.reduce((acc, p) => acc + p.byteLength, 0);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    totalBytes += value.byteLength;
    if (totalBytes > MAX_URL_UPLOAD_BYTES) {
      await reader.cancel();
      return {
        uploaded: false,
        reason: "TOO_LARGE",
        message: "حجم فایل بیش از ۴۵ مگابایت است."
      };
    }

    bufferParts.push(value);
    bufferedBytes += value.byteLength;

    while (bufferedBytes >= CHUNK_ALIGN_BYTES) {
      flushChunk(CHUNK_ALIGN_BYTES);
    }
  }

  flushChunk();

  if (totalBytes === 0) {
    return {
      uploaded: false,
      reason: "FETCH_FAILED",
      message: "فایل دریافت‌شده خالی بود."
    };
  }

  const fileName = extractFilenameFromHeaders(contentDisposition, response.url, contentType);
  const repoPath = `uploads/${Date.now()}-${fileName}`;
  const blobSha = await createGitBlobFromBase64Chunks(env, base64Chunks);

  return {
    uploaded: true,
    repoPath,
    blobSha,
    fileName,
    fileSize: totalBytes
  };
}
