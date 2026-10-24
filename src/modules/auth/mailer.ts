import { Resend } from "resend";
import type { Env } from "@/config/env";
import { withTimeout } from "@/lib/with-timeout";

interface EmailAttachment {
    content: Buffer;
    filename: string;
    contentId: string;
    contentType?: string;
}

export interface Email {
    to: string;
    subject: string;
    text: string;
    html: string;
    attachments?: EmailAttachment[];
}

export interface Mailer {
    send: (email: Email) => Promise<void>;
    close: () => void;
}

export function createResendMailer(env: Pick<Env, "RESEND_API_KEY" | "MAIL_FROM">): Mailer {
    const resend = new Resend(env.RESEND_API_KEY);
    return {
        async send(email) {
            const result = await withTimeout(
                resend.emails.send({
                    from: env.MAIL_FROM,
                    to: email.to,
                    subject: email.subject,
                    text: email.text,
                    html: email.html,
                    ...(email.attachments
                        ? {
                              attachments: email.attachments.map((file) => ({
                                  content: Buffer.isBuffer(file.content)
                                      ? file.content.toString("base64")
                                      : file.content,
                                  filename: file.filename,
                                  contentId: file.contentId,
                                  ...(file.contentType ? { contentType: file.contentType } : {}),
                              })),
                          }
                        : {}),
                }),
                10000,
                "Resend send"
            );
            if (result.error) {
                throw new Error(result.error.message);
            }
        },
        close() {
            return;
        },
    };
}
