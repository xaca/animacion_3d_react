// Optional automatic invitation emails through EmailJS (free plan: ~200 emails/month),
// sent from the admin's browser through the admin's own Gmail. Off unless the three
// variables below are set in `.env.local` (never committed):
//
//   VITE_EMAILJS_SERVICE_ID=service_xxx
//   VITE_EMAILJS_TEMPLATE_ID=template_xxx
//   VITE_EMAILJS_PUBLIC_KEY=xxxxxxxx
//
// The EmailJS template must use the variables {{to_email}}, {{subject}} and {{message}}.
// Restrict the public key to your site's domain in the EmailJS dashboard.

const env = import.meta.env as Record<string, string | undefined>;
const SERVICE_ID = env.VITE_EMAILJS_SERVICE_ID;
const TEMPLATE_ID = env.VITE_EMAILJS_TEMPLATE_ID;
const PUBLIC_KEY = env.VITE_EMAILJS_PUBLIC_KEY;

export const emailJsEnabled = Boolean(SERVICE_ID && TEMPLATE_ID && PUBLIC_KEY);

export async function sendInviteEmail(to: string, subject: string, message: string) {
    if (!emailJsEnabled) throw new Error("EmailJS no está configurado (.env.local).");
    const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            service_id: SERVICE_ID,
            template_id: TEMPLATE_ID,
            user_id: PUBLIC_KEY,
            template_params: { to_email: to, subject, message },
        }),
    });
    if (!res.ok) throw new Error(`EmailJS respondió ${res.status}: ${await res.text()}`);
}
