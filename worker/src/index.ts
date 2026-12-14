import { processTelegramUpdate } from "./bot";
import type { TelegramUpdate } from "./types";

async function timingSafeSecretMatch(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected))
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (request.method === "GET" && url.pathname === "/health") {
        return Response.json({ ok: true, service: "university-portal-bot" });
      }

      if (request.method !== "POST" || url.pathname !== "/webhook") {
        return Response.json({ error: "Not found" }, { status: 404 });
      }

      const providedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      const isValidSecret = await timingSafeSecretMatch(
        providedSecret,
        env.TELEGRAM_WEBHOOK_SECRET
      );

      if (!isValidSecret) {
        console.warn(
          JSON.stringify({
            message: "Rejected webhook request with invalid secret token",
            path: url.pathname
          })
        );
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      const update = (await request.json()) as TelegramUpdate;

      console.log(
        JSON.stringify({
          message: "Accepted Telegram webhook update",
          updateId: update.update_id,
          hasMessage: Boolean(update.message),
          hasCallbackQuery: Boolean(update.callback_query)
        })
      );

      ctx.waitUntil(processTelegramUpdate(env, update));

      return Response.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(
        JSON.stringify({
          message: "Unhandled worker error",
          error: message,
          path: new URL(request.url).pathname
        })
      );
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  }
} satisfies ExportedHandler<Env>;
