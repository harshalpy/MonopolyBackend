import { describe, expect, mock, test } from "bun:test";

const send = mock((_payload: unknown) => Promise.resolve({ data: { id: "email_1" }, error: null }));

void mock.module("resend", () => ({
    Resend: class {
        emails = { send };
    },
}));

const { createResendMailer } = await import("@/modules/auth/mailer");

describe("createResendMailer", () => {
    test("base64-encodes Buffer attachments so CID images survive JSON", async () => {
        send.mockClear();
        const mailer = createResendMailer({
            RESEND_API_KEY: "re_test",
            MAIL_FROM: "Deal Empire <onboarding@example.test>",
        });
        const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
        await mailer.send({
            to: "felix@example.test",
            subject: "Hi",
            text: "Hi",
            html: '<img src="cid:deal-empire-logo">',
            attachments: [
                {
                    content: bytes,
                    filename: "logo-mark.png",
                    contentId: "deal-empire-logo",
                    contentType: "image/png",
                },
            ],
        });
        expect(send).toHaveBeenCalledTimes(1);
        const firstCall = send.mock.calls[0];
        if (!firstCall) throw new Error("expected Resend send to be called");
        const payload = firstCall[0] as {
            attachments: {
                content: string;
                contentId: string;
            }[];
        };
        expect(payload.attachments[0]?.contentId).toBe("deal-empire-logo");
        expect(payload.attachments[0]?.content).toBe(bytes.toString("base64"));
        expect(typeof payload.attachments[0]?.content).toBe("string");
    });
});
