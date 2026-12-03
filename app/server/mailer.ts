// Sends the app's own email: password resets, invitations and address changes.
// Plain text only. Without SMTP settings nothing is sent, and callers say so.

import nodemailer from "nodemailer";
import { smtp } from "./config.ts";

export const PRODUCT = "Workspace";
export const mailConfigured = smtp !== null;

/** An email that could not be sent. The message is safe to show to the person who asked for it. */
export class MailError extends Error {}

const transport = smtp
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.port === 465,
      requireTLS: smtp.port !== 465 && smtp.startTls,
      ignoreTLS: smtp.port !== 465 && !smtp.startTls,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? "" } : undefined,
      tls: { rejectUnauthorized: smtp.rejectUnauthorized },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
  : null;

export async function sendMail(message: { to: string; subject: string; text: string }): Promise<void> {
  if (!transport || !smtp) {
    console.error(`Email to ${message.to} was not sent: SMTP_HOST and SMTP_FROM are not set.`);
    throw new MailError("This server is not set up to send email.");
  }
  try {
    await transport.sendMail({ from: smtp.from, ...message });
  } catch (error) {
    // The cause can name the mail server and account, so it goes to the log only.
    console.error(`Email to ${message.to} was not sent:`, error instanceof Error ? error.message : error);
    throw new MailError("The email could not be sent. Check the server's SMTP settings.");
  }
}

/** For email that is sent after the request has been answered. Failures are logged by sendMail. */
export function sendMailLater(message: { to: string; subject: string; text: string }): void {
  sendMail(message).catch(() => {});
}
