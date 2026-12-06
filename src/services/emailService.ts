import nodemailer from 'nodemailer';
import { Resend } from 'resend';

export type EmailDeliveryMode = 'brevo' | 'smtp' | 'resend' | 'console';

export type EmailDeliveryErrorCode =
  | 'EMAIL_AUTH_FAILED'
  | 'EMAIL_CONNECTION_FAILED'
  | 'EMAIL_PROVIDER_ERROR';

export class EmailDeliveryError extends Error {
  public readonly status: number;
  public readonly statusCode: number;
  public readonly code: EmailDeliveryErrorCode;
  public readonly technicalDetail: string;

  constructor(
    code: EmailDeliveryErrorCode,
    message: string,
    technicalDetail: string,
    status = 503
  ) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.status = status;
    this.statusCode = status;
    this.technicalDetail = technicalDetail;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const buildEmailDeliveryError = (
  provider: 'brevo' | 'smtp' | 'resend',
  rawReason: string
): EmailDeliveryError => {
  const normalized = rawReason.toLowerCase();

  if (
    /535|eauth|badcredentials|invalid login|username and password not accepted|invalid api key|unauthorized|authentication failed|401/.test(
      normalized
    )
  ) {
    return new EmailDeliveryError(
      'EMAIL_AUTH_FAILED',
      'Layanan pengiriman email sedang mengalami gangguan konfigurasi server. Silakan hubungi admin SOJU atau coba beberapa saat lagi.',
      `[${provider.toUpperCase()}] ${rawReason}`,
      503
    );
  }

  if (
    /econnection|etimedout|enotfound|econnrefused|ehostunreach|timeout|socket|network/.test(
      normalized
    )
  ) {
    return new EmailDeliveryError(
      'EMAIL_CONNECTION_FAILED',
      'Server pengiriman email sedang tidak dapat dijangkau. Silakan periksa koneksi Anda dan coba beberapa saat lagi.',
      `[${provider.toUpperCase()}] ${rawReason}`,
      503
    );
  }

  return new EmailDeliveryError(
    'EMAIL_PROVIDER_ERROR',
    'Gagal mengirim email saat ini. Silakan coba lagi dalam beberapa menit atau hubungi admin SOJU.',
    `[${provider.toUpperCase()}] ${rawReason}`,
    503
  );
};

export interface EmailSendResult {
  delivered: boolean;
  mode: EmailDeliveryMode;
  messageId?: string;
  to: string;
  subject: string;
  actionUrl: string;
}

export interface PasswordResetEmailParams {
  to: string;
  nama?: string;
  token: string;
  targetType: 'ADMIN' | 'CUSTOMER';
  actionUrl?: string;
  expiresInMinutes?: number;
}

export interface VerificationEmailParams {
  to: string;
  nama?: string;
  token: string;
  actionUrl?: string;
  expiresInMinutes?: number;
  clientSource?: 'web' | 'mobile';
}

export interface AdminInviteEmailParams {
  to: string;
  nama: string;
  peran?: 'ADMIN' | 'SUPER_ADMIN';
  token: string;
  invitedBy?: string;
  actionUrl?: string;
  expiresInMinutes?: number;
}

interface InternalEmailPayload {
  to: string;
  subject: string;
  actionUrl: string;
  token: string;
  html: string;
  text: string;
}

const DEFAULT_EMAIL_FROM = 'SOJU FnB <no-reply@example.com>';
const DEFAULT_WEB_APP_URL = 'http://localhost:3000';

const getWebAppBaseUrl = (): string => {
  const raw = process.env.WEB_APP_URL?.trim() || DEFAULT_WEB_APP_URL;
  return raw.replace(/\/+$/, '');
};

const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
const DEFAULT_SMTP_PORT = 465;

const getSmtpConfig = () => {
  const user = (process.env.SMTP_USER || process.env.GMAIL_USER || '').trim();
  const rawPass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || '').trim();
  const pass = rawPass.replace(/\s+/g, '');

  if (!user || !pass) {
    return null;
  }

  const host = process.env.SMTP_HOST?.trim() || DEFAULT_SMTP_HOST;
  const parsedPort = Number(process.env.SMTP_PORT);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : DEFAULT_SMTP_PORT;
  const secureEnv = process.env.SMTP_SECURE?.trim().toLowerCase();
  const secure =
    secureEnv === 'true' ? true : secureEnv === 'false' ? false : port === 465;

  return { host, port, secure, user, pass };
};

const getEmailFrom = (smtpUser?: string): string => {
  const configured = process.env.EMAIL_FROM?.trim();
  if (configured) {
    return configured;
  }
  if (smtpUser) {
    return `SOJU FnB <${smtpUser}>`;
  }
  return DEFAULT_EMAIL_FROM;
};

const escapeHtml = (value: string): string => {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

interface BrandedEmailTemplateParams {
  recipientEmail: string;
  heading: string;
  preheader?: string;
  greetingName: string;
  bodyHtml: string;
  ctaLabel: string;
  actionUrl: string;
  expiresInMinutes: number;
}

const renderBrandedEmailHtml = (params: BrandedEmailTemplateParams): string => {
  const safeName = escapeHtml(params.greetingName);
  const safeEmail = escapeHtml(params.recipientEmail);
  const safeHeading = escapeHtml(params.heading);
  const safePreheader = params.preheader ? escapeHtml(params.preheader) : '';
  const safeCta = escapeHtml(params.ctaLabel);
  const safeUrl = escapeHtml(params.actionUrl);

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeading}</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#F8FAFC;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E293B;">
  ${safePreheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>` : ''}
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;margin:0 auto;">
    <tr>
      <td style="background-color:#EBF2FF;border:1.5px solid #93B4FF;border-radius:24px;padding:32px 24px 24px 24px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td style="padding-bottom:28px;">
              <span style="font-size:28px;font-weight:800;letter-spacing:-0.03em;color:#1565F5;">SOJU FnB</span>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:16px;">
              <h1 style="margin:0;font-size:24px;line-height:1.25;font-weight:800;color:#1E293B;">${safeHeading}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:14px;font-size:15px;line-height:1.6;color:#334155;">
              Halo, ${safeName}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:24px;font-size:15px;line-height:1.6;color:#334155;">
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:20px;">
              <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#0B57D0;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;padding:13px 28px;border-radius:999px;">
                ${safeCta}
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:28px;font-size:12px;line-height:1.55;color:#64748B;word-break:break-all;">
              Tautan berlaku selama <strong>${params.expiresInMinutes} menit</strong>. Jika tombol tidak berfungsi, salin tautan berikut:<br />
              <a href="${safeUrl}" style="color:#1565F5;text-decoration:underline;">${safeUrl}</a>
            </td>
          </tr>
          <tr>
            <td style="background-color:#FFFFFF;border-radius:16px;padding:20px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="font-size:12.5px;line-height:1.65;color:#475569;padding-bottom:14px;">
                    Email ini dikirim ke <a href="mailto:${safeEmail}" style="color:#1565F5;text-decoration:underline;">${safeEmail}</a>. Jika Anda tidak ingin menerima email seperti ini lagi, Anda dapat berhenti berlangganan atau mengatur preferensi email.
                  </td>
                </tr>
                <tr>
                  <td style="font-size:12.5px;line-height:1.6;color:#475569;padding-bottom:18px;border-bottom:1px solid #E2E8F0;">
                    SOJU FnB Management, Jl. Veteran, Malang, Jawa Timur 65145
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:16px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td style="font-size:18px;font-weight:800;letter-spacing:-0.02em;color:#1565F5;">
                          SOJU FnB
                        </td>
                        <td align="right" style="font-size:12px;font-weight:700;color:#64748B;">
                          <span style="display:inline-block;padding:4px 8px;border-radius:6px;background-color:#F1F5F9;color:#475569;margin-left:6px;">X</span>
                          <span style="display:inline-block;padding:4px 8px;border-radius:6px;background-color:#F1F5F9;color:#475569;margin-left:6px;">f</span>
                          <span style="display:inline-block;padding:4px 8px;border-radius:6px;background-color:#F1F5F9;color:#475569;margin-left:6px;">in</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const parseEmailFromHeader = (rawFrom: string): { name: string; email: string } => {
  const match = rawFrom.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  if (match) {
    return {
      name: match[1].replace(/^["']|["']$/g, '').trim() || 'SOJU FnB',
      email: match[2].trim(),
    };
  }
  return { name: 'SOJU FnB', email: rawFrom.trim() };
};

const dispatchEmail = async (payload: InternalEmailPayload): Promise<EmailSendResult> => {
  const brevoApiKey = process.env.BREVO_API_KEY?.trim();

  if (brevoApiKey) {
    const sender = parseEmailFromHeader(getEmailFrom());
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'api-key': brevoApiKey,
        },
        body: JSON.stringify({
          sender,
          to: [{ email: payload.to }],
          subject: payload.subject,
          htmlContent: payload.html,
          textContent: payload.text,
        }),
        signal: AbortSignal.timeout(12_000),
      });

      const rawText = await response.text();
      let parsed: { messageId?: string; message?: string; code?: string } | null = null;
      try {
        parsed = rawText ? (JSON.parse(rawText) as { messageId?: string; message?: string; code?: string }) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok) {
        const reason = `${response.status} ${parsed?.code || ''} ${parsed?.message || rawText}`.trim();
        const friendlyError = buildEmailDeliveryError('brevo', reason);
        if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
          console.error('[EmailService][BREVO_ERROR]', friendlyError.code, friendlyError.technicalDetail);
        }
        throw friendlyError;
      }

      return {
        delivered: true,
        mode: 'brevo',
        messageId: parsed?.messageId,
        to: payload.to,
        subject: payload.subject,
        actionUrl: payload.actionUrl,
      };
    } catch (error) {
      if (error instanceof EmailDeliveryError) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      const friendlyError = buildEmailDeliveryError('brevo', reason);
      if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
        console.error('[EmailService][BREVO_ERROR]', friendlyError.code, friendlyError.technicalDetail);
      }
      throw friendlyError;
    }
  }

  const smtpConfig = getSmtpConfig();

  if (smtpConfig) {
    const from = getEmailFrom(smtpConfig.user);
    const transporter = nodemailer.createTransport({
      host: smtpConfig.host,
      port: smtpConfig.port,
      secure: smtpConfig.secure,
      auth: {
        user: smtpConfig.user,
        pass: smtpConfig.pass,
      },
    });

    try {
      const info = await transporter.sendMail({
        from,
        to: payload.to,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      });

      return {
        delivered: true,
        mode: 'smtp',
        messageId: info.messageId,
        to: payload.to,
        subject: payload.subject,
        actionUrl: payload.actionUrl,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const friendlyError = buildEmailDeliveryError('smtp', reason);
      if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
        console.error('[EmailService][SMTP_ERROR]', friendlyError.code, friendlyError.technicalDetail);
      }
      throw friendlyError;
    }
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = getEmailFrom();

  if (!apiKey) {
    console.info(
      '[EmailService][LOCAL_FALLBACK]',
      JSON.stringify({
        mode: 'console',
        from,
        to: payload.to,
        subject: payload.subject,
        actionUrl: payload.actionUrl,
        token: payload.token,
      })
    );

    return {
      delivered: true,
      mode: 'console',
      to: payload.to,
      subject: payload.subject,
      actionUrl: payload.actionUrl,
    };
  }

  const resend = new Resend(apiKey);
  const response = await resend.emails.send({
    from,
    to: [payload.to],
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
  });

  if (response.error) {
    const friendlyError = buildEmailDeliveryError('resend', response.error.message || 'Unknown error');
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.error('[EmailService][RESEND_ERROR]', friendlyError.code, friendlyError.technicalDetail);
    }
    throw friendlyError;
  }

  return {
    delivered: true,
    mode: 'resend',
    messageId: response.data?.id,
    to: payload.to,
    subject: payload.subject,
    actionUrl: payload.actionUrl,
  };
};

export const sendPasswordResetEmail = async (
  params: PasswordResetEmailParams
): Promise<EmailSendResult> => {
  const baseUrl = getWebAppBaseUrl();
  const defaultPath =
    params.targetType === 'ADMIN' ? '/reset-password' : '/customer/reset-password';
  const actionUrl =
    params.actionUrl?.trim() ||
    `${baseUrl}${defaultPath}?token=${encodeURIComponent(params.token)}`;
  const expiresInMinutes = params.expiresInMinutes ?? 45;
  const greetingName = params.nama?.trim() || 'Pengguna';
  const subject =
    params.targetType === 'ADMIN'
      ? 'Reset Password Akun Admin SOJU FnB'
      : 'Reset Password Akun Pelanggan SOJU FnB';

  const html = renderBrandedEmailHtml({
    recipientEmail: params.to,
    heading: 'Lupa Password!',
    preheader: `Halo ${greetingName}, klik tombol di dalam email ini untuk mengatur ulang password akun SOJU FnB Anda.`,
    greetingName,
    bodyHtml: 'Klik tombol biru di bawah untuk membuat password baru.',
    ctaLabel: 'Create new password',
    actionUrl,
    expiresInMinutes,
  });

  const text = [
    `Halo ${greetingName},`,
    'Kami menerima permintaan untuk mengatur ulang kata sandi akun SOJU FnB Anda.',
    `Gunakan tautan berikut untuk membuat kata sandi baru (berlaku selama ${expiresInMinutes} menit):`,
    actionUrl,
    'Jika Anda tidak merasa mengajukan permintaan ini, abaikan email ini.',
  ].join('\n\n');

  return dispatchEmail({
    to: params.to,
    subject,
    actionUrl,
    token: params.token,
    html,
    text,
  });
};

export const sendVerificationEmail = async (
  params: VerificationEmailParams
): Promise<EmailSendResult> => {
  const baseUrl = getWebAppBaseUrl();
  const sourceSuffix = params.clientSource === 'mobile' ? '&source=mobile' : '';
  const actionUrl =
    params.actionUrl?.trim() ||
    `${baseUrl}/customer/verifikasi-email?token=${encodeURIComponent(params.token)}${sourceSuffix}`;
  const expiresInMinutes = params.expiresInMinutes ?? 45;
  const greetingName = params.nama?.trim() || 'Pelanggan';
  const subject = 'Verifikasi Email Akun SOJU FnB';

  const html = renderBrandedEmailHtml({
    recipientEmail: params.to,
    heading: 'Verifikasi Email!',
    preheader: `Halo ${greetingName}, klik tautan verifikasi di dalam email ini untuk mengaktifkan akun SOJU FnB Anda.`,
    greetingName,
    bodyHtml:
      'Terima kasih telah mendaftar di SOJU FnB. Klik tombol biru di bawah untuk memverifikasi alamat email Anda.',
    ctaLabel: 'Verifikasi Email',
    actionUrl,
    expiresInMinutes,
  });

  const text = [
    `Halo ${greetingName},`,
    'Terima kasih telah mendaftar di SOJU FnB.',
    `Verifikasi alamat email Anda melalui tautan berikut (berlaku selama ${expiresInMinutes} menit):`,
    actionUrl,
    'Jika Anda tidak mendaftar di SOJU FnB, silakan abaikan email ini.',
  ].join('\n\n');

  return dispatchEmail({
    to: params.to,
    subject,
    actionUrl,
    token: params.token,
    html,
    text,
  });
};

export const sendAdminInviteEmail = async (
  params: AdminInviteEmailParams
): Promise<EmailSendResult> => {
  const baseUrl = getWebAppBaseUrl();
  const actionUrl =
    params.actionUrl?.trim() ||
    `${baseUrl}/reset-password?token=${encodeURIComponent(params.token)}&purpose=invite`;
  const expiresInMinutes = params.expiresInMinutes ?? 60;
  const roleLabel = params.peran === 'SUPER_ADMIN' ? 'Super Admin' : 'Admin';
  const inviterInfo = params.invitedBy?.trim()
    ? ` oleh ${params.invitedBy.trim()}`
    : '';
  const subject = 'Undangan Akun Admin SOJU FnB';

  const safeInviter = escapeHtml(inviterInfo);

  const html = renderBrandedEmailHtml({
    recipientEmail: params.to,
    heading: 'Undangan Akun Admin!',
    preheader: `Halo ${params.nama.trim()}, Anda diundang sebagai ${roleLabel} di dashboard SOJU FnB.`,
    greetingName: params.nama.trim(),
    bodyHtml: `Anda telah diundang${safeInviter} sebagai <strong>${roleLabel}</strong> di dashboard SOJU FnB. Klik tombol biru di bawah untuk mengatur password akun Anda.`,
    ctaLabel: 'Create new password',
    actionUrl,
    expiresInMinutes,
  });

  const text = [
    `Halo ${params.nama.trim()},`,
    `Anda telah diundang${inviterInfo} sebagai ${roleLabel} di dashboard SOJU FnB.`,
    `Silakan atur kata sandi akun Anda melalui tautan berikut (berlaku selama ${expiresInMinutes} menit):`,
    actionUrl,
  ].join('\n\n');

  return dispatchEmail({
    to: params.to,
    subject,
    actionUrl,
    token: params.token,
    html,
    text,
  });
};

export interface PromotionalCampaignEmailParams {
  to: string;
  nama: string;
  subject: string;
  bodyText: string;
  unsubscribeUrl: string;
  ctaUrl?: string;
  ctaLabel?: string;
  isTest?: boolean;
}

export const sendPromotionalCampaignEmail = async (
  params: PromotionalCampaignEmailParams
): Promise<EmailSendResult> => {
  const baseUrl = getWebAppBaseUrl();
  const ctaUrl = params.ctaUrl?.trim() || `${baseUrl}/customer/menu`;
  const ctaLabel = params.ctaLabel?.trim() || 'Lihat Menu & Pesan Sekarang';
  const safeName = escapeHtml(params.nama.trim() || 'Pelanggan SOJU');
  const safeEmail = escapeHtml(params.to.trim());
  const safeSubject = escapeHtml(params.subject.trim());
  const safeCta = escapeHtml(ctaLabel);
  const safeCtaUrl = escapeHtml(ctaUrl);
  const safeUnsubUrl = escapeHtml(params.unsubscribeUrl.trim());
  const formattedBodyHtml = escapeHtml(params.bodyText.trim()).replace(/\r?\n/g, '<br />');
  const testPrefix = params.isTest ? '[UJI COBA] ' : '';
  const finalSubject = `${testPrefix}${params.subject.trim()}`;

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeSubject}</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#F8FAFC;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E293B;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Halo ${safeName}, ada promo terbaru dari SOJU FnB untuk Anda!</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;margin:0 auto;">
    <tr>
      <td style="background-color:#EBF2FF;border:1.5px solid #93B4FF;border-radius:24px;padding:30px 24px 24px 24px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td style="padding-bottom:20px;">
              <span style="font-size:26px;font-weight:800;letter-spacing:-0.03em;color:#1565F5;">SOJU FnB</span>
              ${params.isTest ? '<span style="margin-left:8px;display:inline-block;padding:3px 8px;border-radius:999px;background:#FEF3C7;color:#92400E;font-size:11px;font-weight:700;">UJI COBA</span>' : ''}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:14px;">
              <h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:800;color:#1E293B;">${safeSubject}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:12px;font-size:15px;line-height:1.6;color:#334155;">
              Halo, <strong>${safeName}</strong>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:24px;font-size:15px;line-height:1.65;color:#1E293B;">
              ${formattedBodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:24px;">
              <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#0B57D0;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;padding:13px 28px;border-radius:999px;">
                ${safeCta}
              </a>
            </td>
          </tr>
          <tr>
            <td style="background-color:#FFFFFF;border-radius:16px;padding:18px;">
              <p style="margin:0 0 10px 0;font-size:12.5px;line-height:1.6;color:#475569;">
                Email promo ini dikirim ke <strong>${safeEmail}</strong> karena Anda mengaktifkan izin info promo SOJU FnB.
              </p>
              <p style="margin:0;font-size:12.5px;line-height:1.6;color:#475569;">
                Tidak ingin menerima email promo lagi?
                <a href="${safeUnsubUrl}" style="color:#1565F5;font-weight:700;text-decoration:underline;">Berhenti Berlangganan (1 Klik)</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Halo ${params.nama.trim() || 'Pelanggan SOJU'},`,
    params.bodyText.trim(),
    `Lihat menu SOJU FnB: ${ctaUrl}`,
    `Berhenti berlangganan email promo: ${params.unsubscribeUrl.trim()}`,
  ].join('\n\n');

  return dispatchEmail({
    to: params.to.trim(),
    subject: finalSubject,
    actionUrl: ctaUrl,
    token: 'campaign-promo',
    html,
    text,
  });
};
