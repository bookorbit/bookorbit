import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { EmailEncryptionService } from './email-encryption.service';
import { EmailProviderRepository } from './email-provider.repository';
import { EmailTransportService } from './email-transport.service';
import { escapeHtml, mailButton, mailHeading, mailPage, mailText } from './mail-page';

@Injectable()
export class SystemMailService {
  private readonly logger = new Logger(SystemMailService.name);
  private readonly event = 'system-mail.password-reset';

  constructor(
    private readonly repo: EmailProviderRepository,
    private readonly encryption: EmailEncryptionService,
    private readonly transport: EmailTransportService,
    private readonly config: ConfigService,
  ) {}

  async isConfigured(): Promise<boolean> {
    const [provider] = await this.repo.findSystemProvider();
    return !!provider;
  }

  async sendPasswordReset(to: string, name: string, rawToken: string): Promise<void> {
    const startedAt = Date.now();
    const appUrl = (this.config.get<string>('app.appUrl') ?? '').replace(/\/+$/, '');
    const resetUrl = `${appUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
    this.logger.log(`[${this.event}] [start] toEmail=${to} - password reset send started`);

    if (this.config.get('app.nodeEnv') !== 'production') {
      this.logger.debug(`[${this.event}] [start] toEmail=${to} - password reset requested in non-production environment`);
    }

    const [provider] = await this.repo.findSystemProvider();
    if (!provider) {
      this.logger.error(
        `[${this.event}] [fail] toEmail=${to} durationMs=${Date.now() - startedAt} errorClass=ServiceUnavailableException error="system mail provider not configured" - password reset send failed`,
      );
      throw new ServiceUnavailableException('System mail provider is not configured');
    }

    const password = provider.passwordEnc ? this.encryption.decrypt(provider.passwordEnc) : undefined;
    const transporter = this.transport.buildTransporter({
      host: provider.host,
      port: provider.port,
      username: provider.username,
      password: password ?? null,
      auth: provider.auth,
      ssl: provider.ssl,
      startTls: provider.startTls,
      tlsRejectUnauthorized: provider.tlsRejectUnauthorized,
    });

    const from = provider.fromAddress ? (provider.fromName ? `${provider.fromName} <${provider.fromAddress}>` : provider.fromAddress) : undefined;

    try {
      await transporter.sendMail({
        from,
        to,
        subject: 'Reset your password',
        text: this.buildResetText(name, resetUrl),
        html: this.buildResetHtml(name, resetUrl),
      });
      this.logger.log(`[${this.event}] [end] toEmail=${to} durationMs=${Date.now() - startedAt} - password reset send completed`);
    } catch (error) {
      const errorClass = error instanceof Error && error.name ? error.name : 'Error';
      const errorMessage = this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
      this.logger.error(
        `[${this.event}] [fail] toEmail=${to} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - password reset send failed`,
      );
      throw new ServiceUnavailableException('Password reset email delivery failed');
    }
  }

  private buildResetText(name: string, resetUrl: string): string {
    return [
      `Hi ${name},`,
      '',
      'We received a request to reset the password for your account.',
      '',
      'Click the link below to set a new password. This link expires in 15 minutes.',
      '',
      resetUrl,
      '',
      'If you did not request a password reset, you can safely ignore this email.',
      'Your password will not change unless you click the link above.',
    ].join('\n');
  }

  private buildResetHtml(name: string, resetUrl: string): string {
    const link = escapeHtml(resetUrl);
    return mailPage({
      lang: 'en',
      title: 'Reset your password',
      content: `${mailHeading('Reset your password')}
              ${mailText(
                `Hi ${escapeHtml(name)}, we received a request to reset the password for your account.
                This link expires in <strong style="color:#18181b;">15 minutes</strong>.`,
              )}
              ${mailButton(link, 'Reset password')}`,
      footer: `If you did not request a password reset, you can safely ignore this email.
                Your password will not change unless you click the button above.`,
    });
  }

  private sanitizeErrorMessage(value: string): string {
    return value
      .replace(/[\r\n"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
