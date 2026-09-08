import nodemailer from 'nodemailer';
import type { ScanPayload } from '../../shared/types.js';
import type { EmailWindow } from '../../shared/emailContent.js';
import { buildEmailHtml, buildEmailSubject } from '../../shared/emailContent.js';

/**
 * Sends the daily highlight email via Gmail SMTP.
 * Requires a Gmail App Password (not the normal account password):
 *   GMAIL_USER            → your gmail address (sender)
 *   GMAIL_APP_PASSWORD    → 16-char app password
 *   MAIL_TO               → recipient (defaults to GMAIL_USER)
 */
export async function sendDailyEmail(
  payload: ScanPayload,
  now: Date = new Date(),
  window: EmailWindow = {},
) {
  if (payload.refreshStatus?.complete !== true) {
    return { sent: false, reason: 'refresh-incomplete' as const };
  }
  if (payload.refreshStatus?.skipped) {
    return { sent: false, reason: 'refresh-complete' as const };
  }
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  const to = process.env.MAIL_TO || user;

  if (!user || !pass) {
    console.warn('[email] GMAIL_USER / GMAIL_APP_PASSWORD not set — skipping send');
    return { sent: false, reason: 'missing-credentials' as const };
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });

  const info = await transporter.sendMail({
    from: `Sport Advisor <${user}>`,
    to,
    subject: buildEmailSubject(payload, now, window),
    html: buildEmailHtml(payload, now, window),
  });

  return { sent: true as const, messageId: info.messageId };
}
