import type { InlineKeyboardMarkup } from "./types";

const TELEGRAM_API_BASE = "https://api.telegram.org";

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

async function callTelegram<T>(
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<T> {
  const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  const data = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !data.ok || data.result === undefined) {
    throw new Error(`Telegram ${method} failed: ${data.description || response.status}`);
  }
  return data.result;
}

export async function sendMessage(
  token: string,
  chatId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup
): Promise<void> {
  await callTelegram(token, "sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {})
  });
}

export async function editMessageText(
  token: string,
  chatId: number,
  messageId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup
): Promise<void> {
  try {
    await callTelegram(token, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    });
  } catch (err) {
    // Telegram rejects editMessageText if content is identical or message is too old
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("message is not modified")) {
      await sendMessage(token, chatId, text, replyMarkup);
    }
  }
}

export async function answerCallbackQuery(
  token: string,
  callbackQueryId: string,
  text?: string
): Promise<void> {
  try {
    await callTelegram(token, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {})
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "answerCallbackQuery failed",
        error: err instanceof Error ? err.message : String(err)
      })
    );
  }
}

export async function getTelegramFileInfo(
  token: string,
  fileId: string
): Promise<{ file_path: string; file_size?: number }> {
  const result = await callTelegram<{ file_path?: string; file_size?: number }>(
    token,
    "getFile",
    { file_id: fileId }
  );
  if (!result.file_path) {
    throw new Error("Telegram getFile returned no file_path");
  }
  return { file_path: result.file_path, file_size: result.file_size };
}

export async function downloadTelegramFile(
  token: string,
  filePath: string,
  maxBytes: number
): Promise<Uint8Array> {
  const response = await fetch(`${TELEGRAM_API_BASE}/file/bot${token}/${filePath}`);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download Telegram file: HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get("content-length") || "0");
  if (contentLength > maxBytes) {
    throw new Error("FILE_TOO_LARGE");
  }

  // Stream chunks with explicit size cap to avoid unbounded memory buffering
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("FILE_TOO_LARGE");
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
