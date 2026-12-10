import { supabase } from "@/integrations/supabase/client";

/**
 * Asks the server to send the welcome email to the signed-in user's own
 * confirmed address. The server decides the recipient and sends at most once
 * per user; this local flag only avoids repeat calls from the same browser.
 * Fire-and-forget: never blocks or breaks sign-in.
 */
export function requestWelcomeEmailOnce(userId: string, language: string): void {
  const key = `najmah-welcome-requested:${userId}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {
    /* storage unavailable: the server still dedupes */
  }
  try {
    void supabase.functions
      .invoke("send-welcome-email", { body: { language: (language || "en").slice(0, 5) } })
      .catch(() => {
        /* logged server-side */
      });
  } catch {
    /* never break sign-in */
  }
}
