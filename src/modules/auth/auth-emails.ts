import { join } from "node:path";
import type { Email } from "./mailer";
import { readFileSync } from "node:fs";

interface Recipient {
    name: string;
    email: string;
}

interface LinkEmailCopy {
    subject: string;
    preheader: string;
    headline: string;
    lead: string;
    details: readonly string[];
    action: string;
    url: string;
    footnote: string;
}

const LOGO_DATA_URI = `data:image/png;base64,${readFileSync(join(process.cwd(), "assets/brand/logo-mark.png")).toString("base64")}`;

const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function detailRows(details: readonly string[]): string {
    if (details.length === 0) return "";
    const items = details
        .map(
            (line) => `<tr>
                  <td style="padding:0 0 10px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#c9bfb0;">
                    <span style="color:#e8b65a;font-weight:700;padding-right:8px;">&#8226;</span>${escapeHtml(line)}
                  </td>
                </tr>`
        )
        .join("");
    return `<tr>
                  <td style="padding:0 32px 8px 32px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${items}
                    </table>
                  </td>
                </tr>`;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function emailLogoSrc(env: { HOST: string; CORS_ORIGINS: readonly string[] }): string {
    const host = env.HOST.trim().toLowerCase();
    const matched = env.CORS_ORIGINS.find((origin) => {
        try {
            return new URL(origin).hostname.toLowerCase() === host;
        } catch {
            return false;
        }
    });
    const origin = (matched ?? env.CORS_ORIGINS[0])?.replace(/\/$/, "");
    if (!origin) return LOGO_DATA_URI;
    try {
        if (LOOPBACK.has(new URL(origin).hostname.toLowerCase())) return LOGO_DATA_URI;
    } catch {
        return LOGO_DATA_URI;
    }
    return `${origin}/brand/logo-mark.png`;
}

function renderHtml(to: Recipient, copy: LinkEmailCopy, logoSrc: string): string {
    const name = escapeHtml(to.name);
    const email = escapeHtml(to.email);
    const subject = escapeHtml(copy.subject);
    const preheader = escapeHtml(copy.preheader);
    const headline = escapeHtml(copy.headline);
    const lead = escapeHtml(copy.lead);
    const action = escapeHtml(copy.action);
    const footnote = escapeHtml(copy.footnote);
    const href = escapeHtml(copy.url);
    const logo = escapeHtml(logoSrc);
    const year = new Date().getUTCFullYear();
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#0c0a08;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">
    ${preheader}
    &#847;&zwnj;&#160;&#847;&zwnj;&#160;&#847;&zwnj;&#160;&#847;&zwnj;&#160;&#847;&zwnj;&#160;
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0c0a08;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">
          <tr>
            <td align="center" style="padding:0 0 28px 0;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding-right:12px;vertical-align:middle;">
                    <img src="${logo}" width="44" height="44" alt="Deal Empire" style="display:block;width:44px;height:44px;border:0;border-radius:10px;">
                  </td>
                  <td style="vertical-align:middle;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.1;letter-spacing:0.02em;color:#e8b65a;">
                    Deal Empire
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#16120e;border:1px solid rgba(232,182,90,0.28);border-radius:18px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:32px 32px 8px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.4;letter-spacing:0.08em;text-transform:uppercase;color:#e8b65a;">
                    Deal Empire
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 32px 12px 32px;font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.25;color:#f5efe6;">
                    ${headline}
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 32px 8px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#f5efe6;">
                    Hi ${name},
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 32px 20px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:#c9bfb0;">
                    ${lead}
                  </td>
                </tr>
                ${detailRows(copy.details)}
                <tr>
                  <td style="padding:8px 32px 8px 32px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0c0a08;border:1px solid rgba(232,182,90,0.18);border-radius:12px;">
                      <tr>
                        <td style="padding:14px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.45;color:#8a8074;">
                          Account email<br>
                          <span style="color:#f5efe6;font-size:15px;font-weight:600;">${email}</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding:24px 32px 28px 32px;">
                    <!--[if mso]>
                    <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${href}" style="height:52px;v-text-anchor:middle;width:260px;" arcsize="19%" stroke="f" fillcolor="#e8b65a">
                      <w:anchorlock/>
                      <center style="color:#1b1206;font-family:Segoe UI,sans-serif;font-size:16px;font-weight:700;">${action}</center>
                    </v:roundrect>
                    <![endif]-->
                    <!--[if !mso]><!-->
                    <a href="${href}" target="_blank" rel="noopener noreferrer"
                       style="display:inline-block;background-color:#e8b65a;color:#1b1206;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;line-height:52px;text-align:center;text-decoration:none;border-radius:12px;padding:0 32px;min-width:220px;">
                      ${action}
                    </a>
                    <!--<![endif]-->
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 32px 12px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#8a8074;">
                    ${footnote}
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 32px 32px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#6e655c;word-break:break-all;">
                    Button not working? Paste this link into your browser:<br>
                    <a href="${href}" style="color:#e8b65a;text-decoration:underline;">${href}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 8px 0 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#6e655c;text-align:center;">
              If you didn't ask for this, you can ignore this email - nothing will change.<br>
              This is an automated message from Deal Empire. Please don't reply.<br>
              &copy; ${year} Deal Empire
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function linkEmail(to: Recipient, copy: LinkEmailCopy, logoSrc: string): Email {
    const greeting = `Hi ${to.name},`;
    const detailBlock =
        copy.details.length > 0
            ? `\n${copy.details.map((line) => `• ${line}`).join("\n")}\n`
            : "\n";
    return {
        to: to.email,
        subject: copy.subject,
        text: [
            "Deal Empire",
            "",
            copy.headline,
            "",
            greeting,
            "",
            copy.lead,
            detailBlock,
            `Account email: ${to.email}`,
            "",
            `${copy.action}:`,
            copy.url,
            "",
            copy.footnote,
            "",
            "If you didn't ask for this, you can ignore this email - nothing will change.",
            "This is an automated message from Deal Empire. Please don't reply.",
            "",
            "Deal Empire",
        ].join("\n"),
        html: renderHtml(to, copy, logoSrc),
    };
}

export function publicVerifyEmailUrl(url: string): string {
    const parsed = new URL(url);
    if (!/\/verify-email\/?$/.test(parsed.pathname)) return url;
    parsed.pathname = "/auth/verify-email";
    return parsed.toString();
}

export function publicResetPasswordUrl(url: string): string {
    const parsed = new URL(url);
    const match = /\/reset-password\/([^/]+)\/?$/.exec(parsed.pathname);
    if (!match) return url;
    parsed.pathname = `/auth/reset-password/${match[1]}`;
    return parsed.toString();
}

export const verifyEmailEmail = (to: Recipient, url: string, logoSrc: string = LOGO_DATA_URI) =>
    linkEmail(
        to,
        {
            subject: "Confirm your Deal Empire email",
            preheader:
                "Confirm your email to unlock Coin tables and free Coins. Link expires in 1 hour.",
            headline: "Confirm your email",
            lead: "Thanks for joining Deal Empire. Confirm this address so we know it's really you.",
            details: [
                "Unlock Coin tables and ranked matches",
                "Collect free Coins and daily rewards",
                "Keep your account recoverable if you forget your password",
            ],
            action: "Confirm my email",
            url: publicVerifyEmailUrl(url),
            footnote: "This link expires in 1 hour and can only be used once.",
        },
        logoSrc
    );

export const resetPasswordEmail = (to: Recipient, url: string, logoSrc: string = LOGO_DATA_URI) =>
    linkEmail(
        to,
        {
            subject: "Reset your Deal Empire password",
            preheader: "Choose a new password. This link expires in 1 hour.",
            headline: "Reset your password",
            lead: "We got a request to reset the password for this Deal Empire account.",
            details: [
                "Choose a new password with the button below",
                "The link works for 1 hour and only once",
                "After you reset, other devices will be signed out",
            ],
            action: "Choose a new password",
            url: publicResetPasswordUrl(url),
            footnote:
                "If you didn't request a reset, you can ignore this email. Your password stays the same.",
        },
        logoSrc
    );
