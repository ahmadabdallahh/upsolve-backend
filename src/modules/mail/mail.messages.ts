import type { MailMessage } from './mail.types';

const VERIFICATION_LIFETIME_MINUTES = 15;
const RESET_LIFETIME_MINUTES = 30;

export function verificationMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Verify your UpSolve AI Analyzer account',
        text: `Your email verification code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function passwordResetMessage(email: string, token: string): MailMessage {
    return {
        to: email,
        subject: 'Reset your UpSovle AI Analyzer password',
        text: `Use this one-time reset token in the password reset form: ${token}. It expires in ${RESET_LIFETIME_MINUTES} minutes.`,
    };
}

export function emailChangeVerificationMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Confirm your new UpSolve AI Analyzer email',
        text: `Your email change verification code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function emailChangedMessage(oldEmail: string, newEmail: string): MailMessage {
    return {
        to: oldEmail,
        subject: 'Your UpSolve AI Analyzer email changed',
        text: `Your account email is now ${newEmail}. If you did not make this change, reset your password immediately.`,
    };
}

export function analysisCompletedMessage(email: string, analysisId: string): MailMessage {
    return {
        to: email,
        subject: 'Your Codeforces analysis is ready',
        text: `Analysis ${analysisId} completed. Open /api/v1/analyses/${analysisId} to view the report.`,
    };
}

export function twoFactorCodeMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Your UpSolve AI Analyzer two-factor code',
        text: `Your two-factor authentication code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function analysisFailedMessage(email: string, analysisId: string, errorCode: string): MailMessage {
    return {
        to: email,
        subject: 'Your Codeforces analysis failed',
        text: `Analysis ${analysisId} failed with code ${errorCode}. You can retry it from your analysis history.`,
    };
}
