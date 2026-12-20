import type { MailMessage } from './mail.types';

const VERIFICATION_LIFETIME_MINUTES = 15;
const RESET_LIFETIME_MINUTES = 30;

function appLink(frontendUrl: string, path: string): string {
    return `${frontendUrl.replace(/\/+$/, '')}${path}`;
}

export function verificationMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Verify your Upsolve account',
        text: `Your email verification code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function passwordResetMessage(email: string, token: string, frontendUrl: string): MailMessage {
    const link = appLink(
        frontendUrl,
        `/reset-password?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`,
    );
    return {
        to: email,
        subject: 'Reset your Upsolve password',
        text: `Reset your password here: ${link}. Or enter this one-time reset token in the password reset form: ${token}. It expires in ${RESET_LIFETIME_MINUTES} minutes.`,
    };
}

export function emailChangeVerificationMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Confirm your new Upsolve email',
        text: `Your email change verification code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function emailChangedMessage(oldEmail: string, newEmail: string): MailMessage {
    return {
        to: oldEmail,
        subject: 'Your Upsolve email changed',
        text: `Your account email is now ${newEmail}. If you did not make this change, reset your password immediately.`,
    };
}

export function analysisCompletedMessage(
    email: string,
    analysisId: string,
    frontendUrl: string,
): MailMessage {
    const link = appLink(frontendUrl, `/reports/${encodeURIComponent(analysisId)}`);
    return {
        to: email,
        subject: 'Your Codeforces analysis is ready',
        text: `Analysis ${analysisId} completed. View the report: ${link}`,
    };
}

export function twoFactorCodeMessage(email: string, code: string): MailMessage {
    return {
        to: email,
        subject: 'Your Upsolve two-factor code',
        text: `Your two-factor authentication code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    };
}

export function analysisFailedMessage(
    email: string,
    analysisId: string,
    errorCode: string,
    frontendUrl: string,
): MailMessage {
    const link = appLink(frontendUrl, '/dashboard');
    return {
        to: email,
        subject: 'Your Codeforces analysis failed',
        text: `Analysis ${analysisId} failed with code ${errorCode}. Retry it from your dashboard: ${link}`,
    };
}

export function accountLockedMessage(email: string): MailMessage {
    return {
        to: email,
        subject: 'Your Upsolve account was locked',
        text: 'Too many failed login attempts locked your account. Reset your password or try again later.',
    };
}
