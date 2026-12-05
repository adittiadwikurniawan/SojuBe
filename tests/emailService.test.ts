import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sendMock, resendConstructorSpy, smtpSendMailMock, createTransportMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  resendConstructorSpy: vi.fn(),
  smtpSendMailMock: vi.fn(),
  createTransportMock: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock.mockImplementation(() => ({
      sendMail: smtpSendMailMock,
    })),
  },
}));

vi.mock('resend', () => {
  class MockResend {
    emails = {
      send: sendMock,
    };

    constructor(apiKey?: string) {
      resendConstructorSpy(apiKey);
    }
  }

  return {
    Resend: MockResend,
  };
});

import {
  EmailDeliveryError,
  sendAdminInviteEmail,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from '../src/services/emailService';

describe('emailService', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.BREVO_API_KEY;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_SECURE;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.WEB_APP_URL;
    sendMock.mockReset();
    resendConstructorSpy.mockReset();
    smtpSendMailMock.mockReset();
    createTransportMock.mockClear();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('local console fallback (RESEND_API_KEY empty or unset)', () => {
    it('logs structured preview for admin password reset when RESEND_API_KEY is unset', async () => {
      const consoleSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

      const result = await sendPasswordResetEmail({
        to: 'admin@soju.local',
        nama: 'Budi',
        token: 'raw-admin-token-123',
        targetType: 'ADMIN',
      });

      expect(result).toEqual({
        delivered: true,
        mode: 'console',
        to: 'admin@soju.local',
        subject: 'Reset Password Akun Admin SOJU FnB',
        actionUrl: 'http://localhost:3000/reset-password?token=raw-admin-token-123',
      });
      expect(resendConstructorSpy).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy.mock.calls[0][0]).toBe('[EmailService][LOCAL_FALLBACK]');

      const loggedPayload = JSON.parse(String(consoleSpy.mock.calls[0][1]));
      expect(loggedPayload).toMatchObject({
        mode: 'console',
        to: 'admin@soju.local',
        subject: 'Reset Password Akun Admin SOJU FnB',
        actionUrl: 'http://localhost:3000/reset-password?token=raw-admin-token-123',
        token: 'raw-admin-token-123',
      });
    });

    it('falls back to console when RESEND_API_KEY is whitespace-only for customer verification', async () => {
      process.env.RESEND_API_KEY = '   ';
      process.env.WEB_APP_URL = 'https://soju.example.com/';
      const consoleSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

      const result = await sendVerificationEmail({
        to: 'customer@soju.local',
        nama: 'Siti',
        token: 'verify-token-456',
      });

      expect(result).toEqual({
        delivered: true,
        mode: 'console',
        to: 'customer@soju.local',
        subject: 'Verifikasi Email Akun SOJU FnB',
        actionUrl: 'https://soju.example.com/customer/verifikasi-email?token=verify-token-456',
      });
      expect(resendConstructorSpy).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    });

    it('logs structured preview for admin invite email in local mode', async () => {
      process.env.RESEND_API_KEY = '';
      const consoleSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

      const result = await sendAdminInviteEmail({
        to: 'newadmin@soju.local',
        nama: 'Rina',
        peran: 'ADMIN',
        token: 'invite-token-789',
        invitedBy: 'Super Admin',
      });

      expect(result).toEqual({
        delivered: true,
        mode: 'console',
        to: 'newadmin@soju.local',
        subject: 'Undangan Akun Admin SOJU FnB',
        actionUrl: 'http://localhost:3000/reset-password?token=invite-token-789&purpose=invite',
      });
      expect(sendMock).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Resend SDK dispatch (RESEND_API_KEY configured)', () => {
    it('dispatches customer password reset email via Resend SDK', async () => {
      process.env.RESEND_API_KEY = 're_test_mock_key';
      process.env.EMAIL_FROM = 'SOJU FnB <noreply@soju.test>';
      process.env.WEB_APP_URL = 'https://app.soju.test';
      sendMock.mockResolvedValue({ data: { id: 'msg_reset_001' }, error: null });

      const result = await sendPasswordResetEmail({
        to: 'pelanggan@soju.test',
        nama: 'Andi',
        token: 'cust-reset-token',
        targetType: 'CUSTOMER',
        expiresInMinutes: 30,
      });

      expect(resendConstructorSpy).toHaveBeenCalledWith('re_test_mock_key');
      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'SOJU FnB <noreply@soju.test>',
          to: ['pelanggan@soju.test'],
          subject: 'Reset Password Akun Pelanggan SOJU FnB',
        })
      );

      const sentArgs = sendMock.mock.calls[0][0];
      expect(sentArgs.html).toContain(
        'https://app.soju.test/customer/reset-password?token=cust-reset-token'
      );
      expect(sentArgs.text).toContain('30 menit');

      expect(result).toEqual({
        delivered: true,
        mode: 'resend',
        messageId: 'msg_reset_001',
        to: 'pelanggan@soju.test',
        subject: 'Reset Password Akun Pelanggan SOJU FnB',
        actionUrl: 'https://app.soju.test/customer/reset-password?token=cust-reset-token',
      });
    });

    it('dispatches verification email via Resend SDK with custom actionUrl', async () => {
      process.env.RESEND_API_KEY = 're_test_mock_key';
      sendMock.mockResolvedValue({ data: { id: 'msg_verify_002' }, error: null });

      const result = await sendVerificationEmail({
        to: 'buyer@soju.test',
        token: 'verify-xyz',
        actionUrl: 'https://custom.soju.test/verify?token=verify-xyz',
      });

      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'SOJU FnB <no-reply@example.com>',
          to: ['buyer@soju.test'],
          subject: 'Verifikasi Email Akun SOJU FnB',
        })
      );
      expect(result.mode).toBe('resend');
      expect(result.messageId).toBe('msg_verify_002');
      expect(result.actionUrl).toBe('https://custom.soju.test/verify?token=verify-xyz');
    });

    it('dispatches admin invite email via Resend SDK and escapes HTML in user fields', async () => {
      process.env.RESEND_API_KEY = 're_test_mock_key';
      sendMock.mockResolvedValue({ data: { id: 'msg_invite_003' }, error: null });

      const result = await sendAdminInviteEmail({
        to: 'staff@soju.test',
        nama: '<script>alert(1)</script>',
        peran: 'SUPER_ADMIN',
        token: 'invite-abc',
        invitedBy: 'Owner & Co',
      });

      const sentArgs = sendMock.mock.calls[0][0];
      expect(sentArgs.html).not.toContain('<script>');
      expect(sentArgs.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(sentArgs.html).toContain('Owner &amp; Co');
      expect(sentArgs.html).toContain('Super Admin');
      expect(result.mode).toBe('resend');
      expect(result.messageId).toBe('msg_invite_003');
    });

    it('throws a sanitized user-friendly error when Resend SDK returns an auth error', async () => {
      process.env.RESEND_API_KEY = 're_test_mock_key';
      sendMock.mockResolvedValue({
        data: null,
        error: { message: 'Invalid API key' },
      });

      const err = await sendVerificationEmail({
        to: 'fail@soju.test',
        token: 'tok-fail',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect(err.status).toBe(503);
      expect(err.code).toBe('EMAIL_AUTH_FAILED');
      expect(err.message).toContain('gangguan konfigurasi server');
      expect(err.message).not.toContain('Invalid API key');
    });
  });

  describe('Gmail SMTP dispatch (SMTP_USER & SMTP_PASS configured)', () => {
    it('dispatches email via Gmail SMTP with normalized App Password and default Gmail sender', async () => {
      process.env.SMTP_USER = 'soju.demo@gmail.com';
      process.env.SMTP_PASS = 'abcd efgh ijkl mnop';
      process.env.WEB_APP_URL = 'https://soju.test';
      smtpSendMailMock.mockResolvedValue({ messageId: '<smtp-001@gmail.com>' });

      const result = await sendPasswordResetEmail({
        to: 'pelanggan@soju.test',
        nama: 'Adit',
        token: 'smtp-reset-token',
        targetType: 'CUSTOMER',
      });

      expect(createTransportMock).toHaveBeenCalledWith({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: {
          user: 'soju.demo@gmail.com',
          pass: 'abcdefghijklmnop',
        },
      });
      expect(smtpSendMailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'SOJU FnB <soju.demo@gmail.com>',
          to: 'pelanggan@soju.test',
          subject: 'Reset Password Akun Pelanggan SOJU FnB',
        })
      );
      expect(resendConstructorSpy).not.toHaveBeenCalled();
      expect(result).toEqual({
        delivered: true,
        mode: 'smtp',
        messageId: '<smtp-001@gmail.com>',
        to: 'pelanggan@soju.test',
        subject: 'Reset Password Akun Pelanggan SOJU FnB',
        actionUrl: 'https://soju.test/customer/reset-password?token=smtp-reset-token',
      });
    });

    it('throws a sanitized user-friendly error when SMTP credentials are rejected (535 BadCredentials)', async () => {
      process.env.GMAIL_USER = 'soju.demo@gmail.com';
      process.env.GMAIL_APP_PASSWORD = 'wrongpassword';
      smtpSendMailMock.mockRejectedValue(
        new Error('Invalid login: 535-5.7.8 Username and Password not accepted. BadCredentials - gsmtp')
      );

      const err = await sendVerificationEmail({
        to: 'user@soju.test',
        token: 'tok-smtp-fail',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect(err.status).toBe(503);
      expect(err.code).toBe('EMAIL_AUTH_FAILED');
      expect(err.message).toContain('gangguan konfigurasi server');
      expect(err.message).not.toContain('535');
      expect(err.message).not.toContain('BadCredentials');
      expect(err.message).not.toContain('gsmtp');
    });

    it('throws a connection-friendly error when SMTP server times out', async () => {
      process.env.GMAIL_USER = 'soju.demo@gmail.com';
      process.env.GMAIL_APP_PASSWORD = 'abcdefghijklmnop';
      smtpSendMailMock.mockRejectedValue(new Error('ETIMEDOUT connection failed'));

      const err = await sendVerificationEmail({
        to: 'user@soju.test',
        token: 'tok-smtp-timeout',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect(err.status).toBe(503);
      expect(err.code).toBe('EMAIL_CONNECTION_FAILED');
      expect(err.message).toContain('tidak dapat dijangkau');
      expect(err.message).not.toContain('ETIMEDOUT');
    });
  });

  describe('Brevo HTTP API mode (BREVO_API_KEY configured)', () => {
    it('dispatches via Brevo REST API with api-key header and branded HTML', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-test-brevo-key';
      process.env.EMAIL_FROM = 'SOJU Frozen <no-reply@soju.my.id>';

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ messageId: '<brevo-msg-123@brevo.com>' }),
      } as Response);

      const result = await sendVerificationEmail({
        to: 'pelanggan@soju.test',
        nama: 'Rani',
        token: 'tok-brevo-1',
      });

      expect(result).toMatchObject({
        delivered: true,
        mode: 'brevo',
        messageId: '<brevo-msg-123@brevo.com>',
        to: 'pelanggan@soju.test',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://api.brevo.com/v3/smtp/email');
      expect((init?.headers as Record<string, string>)['api-key']).toBe('xkeysib-test-brevo-key');
      const sentBody = JSON.parse(String(init?.body));
      expect(sentBody.sender).toEqual({ name: 'SOJU Frozen', email: 'no-reply@soju.my.id' });
      expect(sentBody.to).toEqual([{ email: 'pelanggan@soju.test' }]);
      expect(sentBody.htmlContent).toContain('tok-brevo-1');
      expect(sentBody.htmlContent).toContain('mengaktifkan akun SOJU FnB Anda');
    });

    it('appends source=mobile to verification actionUrl when clientSource is mobile', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-test-brevo-key';
      process.env.WEB_APP_URL = 'https://soju.vercel.app/';

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ messageId: '<brevo-mobile-1@brevo.com>' }),
      } as Response);

      const result = await sendVerificationEmail({
        to: 'hp@soju.test',
        nama: 'Rani',
        token: 'tok-mobile-verify',
        clientSource: 'mobile',
      });

      expect(result.actionUrl).toBe(
        'https://soju.vercel.app/customer/verifikasi-email?token=tok-mobile-verify&source=mobile'
      );
      const [, init] = fetchSpy.mock.calls[0];
      const sentBody = JSON.parse(String(init?.body));
      expect(sentBody.htmlContent).toContain('source=mobile');
    });

    it('maps Brevo 401 unauthorized into sanitized EmailDeliveryError without leaking key', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-invalid-key';

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ code: 'unauthorized', message: 'Key not found' }),
      } as Response);

      const err = await sendPasswordResetEmail({
        to: 'owner@soju.test',
        token: 'tok-brevo-fail',
        targetType: 'ADMIN',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect(err.status).toBe(503);
      expect(err.code).toBe('EMAIL_AUTH_FAILED');
      expect(err.message).not.toContain('xkeysib-invalid-key');
    });
  });
});
