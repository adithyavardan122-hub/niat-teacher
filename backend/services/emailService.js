/**
 * emailService.js
 * Nodemailer-based email sender for NIAT OTP authentication.
 *
 * Supports any SMTP provider:
 *   Gmail      → SMTP_HOST=smtp.gmail.com  SMTP_PORT=587
 *   Outlook    → SMTP_HOST=smtp.office365.com SMTP_PORT=587
 *   SendGrid   → SMTP_HOST=smtp.sendgrid.net SMTP_USER=apikey SMTP_PASS=<API_KEY>
 *   Hostinger  → SMTP_HOST=smtp.hostinger.com SMTP_PORT=587
 *
 * For Gmail, generate an App Password (not your login password):
 *   Google Account → Security → 2-Step Verification → App Passwords
 */

import nodemailer from 'nodemailer';

// ── Build transporter lazily so missing env vars don't crash startup ──────────
let _transporter = null;

function getTransporter() {
  if (_transporter) return _transporter;

  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || user;

  if (!host || !user || !pass) {
    console.warn(
      '[emailService] SMTP not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS in backend/.env'
    );
    return null;
  }

  _transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,       // true for port 465 (SSL), false for 587 (STARTTLS)
    auth: { user, pass },
    tls: {
      rejectUnauthorized: process.env.NODE_ENV === 'production',
    },
  });

  console.log(`[emailService] SMTP transporter ready → ${user}@${host}:${port}`);
  return _transporter;
}

/**
 * sendOtpEmail
 * Sends a styled 6-digit OTP email to the student.
 *
 * @param {string} toEmail - recipient email
 * @param {string} otp     - 6-digit code
 * @param {string} name    - student name for personalisation
 * @returns {Promise<boolean>} true if sent, false if SMTP not configured
 */
export async function sendOtpEmail(toEmail, otp, name = 'Student') {
  const transporter = getTransporter();

  if (!transporter) {
    // SMTP not configured — log OTP to console for development
    console.log(
      `\n📧 [EMAIL OTP — SMTP not configured]\n` +
      `   To:   ${toEmail}\n` +
      `   Name: ${name}\n` +
      `   OTP:  ${otp}\n` +
      `   (Set SMTP_HOST/SMTP_USER/SMTP_PASS in backend/.env to send real emails)\n`
    );
    return false;
  }

  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const expiryMinutes = 5;

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NIAT — Your OTP Code</title>
</head>
<body style="margin:0;padding:0;background:#0a0f1e;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0f1e;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0"
          style="background:#111827;border-radius:16px;border:1px solid #1e293b;overflow:hidden;max-width:560px;width:100%;">

          <!-- Header bar -->
          <tr>
            <td height="4" style="background:linear-gradient(90deg,#2563eb,#4f46e5,#2563eb);"></td>
          </tr>

          <!-- Logo row -->
          <tr>
            <td style="padding:32px 40px 0;text-align:center;">
              <div style="display:inline-flex;align-items:center;justify-content:center;
                          width:52px;height:52px;background:#2563eb;border-radius:14px;
                          margin-bottom:12px;">
                <span style="color:#fff;font-size:26px;font-weight:900;">N</span>
              </div>
              <h1 style="margin:0;color:#fff;font-size:20px;font-weight:800;letter-spacing:-0.5px;">
                NIAT ACADEMY
              </h1>
              <p style="margin:4px 0 0;color:#94a3b8;font-size:12px;letter-spacing:0.5px;">
                STUDENT PORTAL · SECURE SIGN-IN
              </p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 8px;color:#cbd5e1;font-size:15px;">
                Hello <strong style="color:#fff;">${name}</strong>,
              </p>
              <p style="margin:0 0 28px;color:#94a3b8;font-size:14px;line-height:1.6;">
                Use the one-time password below to sign in to your NIAT Student Portal.
                This code expires in <strong style="color:#e2e8f0;">${expiryMinutes} minutes</strong>.
              </p>

              <!-- OTP box -->
              <div style="background:#0f172a;border:2px solid #2563eb;border-radius:14px;
                          padding:28px;text-align:center;margin-bottom:28px;">
                <p style="margin:0 0 8px;color:#64748b;font-size:11px;
                           text-transform:uppercase;letter-spacing:2px;font-weight:600;">
                  Your Verification Code
                </p>
                <div style="font-size:40px;font-weight:900;letter-spacing:12px;
                            color:#fff;font-family:'Courier New',monospace;line-height:1.2;">
                  ${otp}
                </div>
              </div>

              <!-- Warning -->
              <div style="background:#1e1b2e;border:1px solid #4f46e5;border-radius:10px;
                          padding:16px;margin-bottom:24px;">
                <p style="margin:0;color:#a5b4fc;font-size:12px;line-height:1.6;">
                  🔒 <strong>Never share this OTP</strong> with anyone.
                  NIAT staff will <strong>never</strong> ask for your OTP.
                  If you did not request this, please ignore this email.
                </p>
              </div>

              <p style="margin:0;color:#475569;font-size:12px;line-height:1.6;">
                This OTP will expire automatically in ${expiryMinutes} minutes.
                After 5 incorrect attempts the code will be locked.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 40px;border-top:1px solid #1e293b;text-align:center;">
              <p style="margin:0;color:#334155;font-size:11px;">
                NIAT Academy Student Portal · Automated message — do not reply
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();

  const info = await transporter.sendMail({
    from: `"NIAT Academy" <${from}>`,
    to: toEmail,
    subject: `${otp} — Your NIAT Sign-In Code (expires in ${expiryMinutes} min)`,
    html,
    text: `Your NIAT sign-in OTP is: ${otp}\nExpires in ${expiryMinutes} minutes.\nDo not share this code with anyone.`,
  });

  console.log(`[emailService] Email OTP sent → ${toEmail} (messageId: ${info.messageId})`);
  return true;
}

/**
 * verifySmtpConnection
 * Call once at server startup to confirm SMTP credentials work.
 */
export async function verifySmtpConnection() {
  const transporter = getTransporter();
  if (!transporter) return false;
  try {
    await transporter.verify();
    console.log('[emailService] SMTP connection verified ✓');
    return true;
  } catch (err) {
    console.warn('[emailService] SMTP verification failed:', err.message);
    return false;
  }
}
