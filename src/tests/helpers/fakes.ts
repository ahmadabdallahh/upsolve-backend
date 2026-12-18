import type { MailDelivery } from '../../modules/mail/mail.types';

export function mailDeliveryStub(overrides: Partial<MailDelivery> = {}): MailDelivery {
  return {
    sendVerification: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
    sendEmailChangeVerification: jest.fn().mockResolvedValue(undefined),
    sendEmailChanged: jest.fn().mockResolvedValue(undefined),
    sendTwoFactorCode: jest.fn().mockResolvedValue(undefined),
    sendAnalysisCompleted: jest.fn().mockResolvedValue(undefined),
    sendAnalysisFailed: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}
