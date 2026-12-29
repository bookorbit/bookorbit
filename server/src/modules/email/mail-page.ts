/** The look of every mail BookOrbit writes itself. All of it is inline, since many mail programs drop the rest. */

const TEXT_COLOR = '#18181b';
const SOFT_COLOR = '#71717a';

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * These take HTML, so whatever goes in is escaped by the caller. They run in the direction of the mail: with
 * `dir="auto"` a Hebrew title would turn an English sentence around.
 */
export const mailHeading = (html: string): string => `<p style="margin:0 0 8px;font-size:20px;font-weight:600;color:${TEXT_COLOR};">${html}</p>`;

export const mailText = (html: string): string => `<p style="margin:0 0 24px;font-size:14px;color:${SOFT_COLOR};line-height:1.6;">${html}</p>`;

export const mailButton = (url: string, html: string): string => `<a href="${url}"
                 style="display:inline-block;padding:11px 24px;background:${TEXT_COLOR};color:#ffffff;font-size:14px;font-weight:500;text-decoration:none;border-radius:6px;">
                ${html}
              </a>`;

export function mailPage({
  lang,
  direction = 'ltr',
  title,
  content,
  footer,
}: {
  lang: string;
  direction?: 'ltr' | 'rtl';
  title: string;
  content: string;
  footer: string;
}): string {
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${direction}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" dir="${direction}" style="background:#f4f4f5;padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="100%" style="max-width:520px;background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);">
          <tr>
            <td style="background:#18181b;padding:24px 32px;">
              <p style="margin:0;color:#ffffff;font-size:18px;font-weight:600;letter-spacing:-0.3px;">BookOrbit</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 32px 24px;">
              ${content}
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px 32px;">
              <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid #e4e4e7;font-size:12px;color:#a1a1aa;line-height:1.6;">
                ${footer}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
