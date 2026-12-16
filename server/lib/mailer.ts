export {
  DEFAULT_MAILER_SENDER_NAME,
  formatSmtpErrorMessage,
  getGmailCredentials,
  isMailerConfigured,
  maskMailerSender,
  sanitizeGmailAppPassword,
  sendTransactionalEmail,
  verifyMailerConnection,
  verifyMailerConnectionDetailed,
  type MailerHealthDiagnostics,
  type TransactionalEmailInput,
  type TransactionalEmailResult,
} from '../../api/_utils/mailer.ts';
