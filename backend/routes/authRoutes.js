import express from 'express';
import rateLimit from 'express-rate-limit';
import { verifyToken }   from '../middleware/verifyToken.js';
import { verifySession } from '../middleware/verifySession.js';
import {
  sendOtpService,
  verifyOtpService,
  lookupStudentService,
  getAllStudentsService,
  storeStudentService,
  sendEmailOtpService,
  verifyEmailOtpService,
} from '../authService.js';
import { getRosterStats } from '../rosterService.js';
import { getMongoStatus }  from '../db.js';
import { signSessionToken } from '../services/jwtService.js';
import { createAssessment } from '../services/recaptchaService.js';

const router = express.Router();

// ─── Rate limiters ─────────────────────────────────────────────────────────────
// 5 OTP send requests per 10 minutes per IP
const otpSendLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many OTP requests. Please wait 10 minutes and try again.' },
});

// 10 verify attempts per 10 minutes per IP
const otpVerifyLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many verification attempts. Please wait 10 minutes.' },
});

// ── GET /api/auth/status ──────────────────────────────────────────────────────
router.get('/status', (_req, res) => {
  const status = getMongoStatus();
  return res.status(200).json({
    success:   true,
    mongo:     status,
    firebase:  { projectId: process.env.FIREBASE_PROJECT_ID || 'niatteachers' },
    timestamp: new Date().toISOString(),
  });
});

// ── GET /api/auth/profile ─────────────────────────────────────────────────────
// Legacy Firebase-token-only protected route (kept for compatibility)
router.get('/profile', verifyToken, (req, res) => {
  return res.status(200).json({
    success: true,
    user: {
      uid:         req.user.uid,
      phoneNumber: req.user.phone_number || req.user.phoneNumber || null,
      email:       req.user.email        || null,
    },
  });
});

// ── GET /api/auth/me ──────────────────────────────────────────────────────────
// Accepts both NIAT JWT and Firebase ID token
router.get('/me', verifySession, (req, res) => {
  return res.status(200).json({
    success: true,
    user: req.user,
  });
});

// ── POST /api/auth/logout ─────────────────────────────────────────────────────
// JWT is stateless — the client just discards the token.
// This endpoint confirms the logout and optionally clears a cookie.
router.post('/logout', (_req, res) => {
  res.clearCookie('niat_session', { httpOnly: true, sameSite: 'None', secure: true });
  return res.status(200).json({ success: true, message: 'Logged out successfully.' });
});

// ── POST /api/auth/verify-phone-token ────────────────────────────────────────
// Receives a Firebase ID token (from frontend after Phone OTP confirmation),
// verifies it, upserts the student, and returns a NIAT JWT.
router.post('/verify-phone-token', otpVerifyLimiter, verifyToken, async (req, res) => {
  try {
    const { name, niatId, phone, email, section, hallTicketNo, applicationId } = req.body;

    const stored = await storeStudentService({
      name,
      niatId,
      phone,
      email,
      section,
      hallTicketNo,
      applicationId,
    });

    const sessionToken = signSessionToken({
      uid:    req.user.uid,
      niatId: stored.student.niatId,
      phone:  stored.student.phone,
      email:  stored.student.email  || email || '',
      name:   stored.student.name,
    });

    return res.status(200).json({
      success:      true,
      message:      'Phone verified successfully.',
      student:      stored.student,
      sessionToken,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/send-otp ───────────────────────────────────────────────────
// Backend SMS fallback (Firebase Phone Auth sends the SMS directly in production)
router.post('/send-otp', otpSendLimiter, async (req, res) => {
  try {
    const { phone, name, niatId } = req.body;
    const result = await sendOtpService({ phone, name, niatId });
    return res.status(200).json({
      success:          true,
      message:          `OTP dispatched to +91 ${result.phone}`,
      phone:            result.phone,
      expiresInSeconds: result.expiresInSeconds,
      mongoConnected:   result.mongoConnected,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/verify-otp ─────────────────────────────────────────────────
router.post('/verify-otp', otpVerifyLimiter, async (req, res) => {
  try {
    const { phone, otp, name, niatId } = req.body;
    const result = await verifyOtpService({ phone, otp, name, niatId });
    return res.status(200).json({
      success:        true,
      message:        'Student verified successfully.',
      student:        result.student,
      mongoConnected: result.mongoConnected,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/verify-recaptcha ──────────────────────────────────────────
// Body: { token, action? }
router.post('/verify-recaptcha', async (req, res) => {
  try {
    const { token, action = 'LOGIN' } = req.body;
    const assessment = await createAssessment({ token, recaptchaAction: action });
    if (!assessment.valid) {
      return res.status(403).json({
        success: false,
        error: `reCAPTCHA verification failed (${assessment.reason || 'low risk score'}).`,
        ...assessment,
      });
    }
    return res.status(200).json({ success: true, ...assessment });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/send-email-otp ─────────────────────────────────────────────
// Body: { niatId, email?, phone, recaptchaToken? }
// Generates a cryptographically random OTP, bcrypt-hashes it, stores it,
// sends a styled email via Nodemailer. OTP is NEVER returned in the response.
router.post('/send-email-otp', otpSendLimiter, async (req, res) => {
  try {
    const { niatId, email, phone, recaptchaToken } = req.body;
    if (recaptchaToken) {
      const assessment = await createAssessment({ token: recaptchaToken, recaptchaAction: 'LOGIN' });
      if (!assessment.valid) {
        return res.status(403).json({
          success: false,
          error: `reCAPTCHA Enterprise check failed (${assessment.reason || 'blocked'}). Please try again.`,
        });
      }
    }
    const result = await sendEmailOtpService({ niatId, email, phone });
    return res.status(200).json({
      success:          true,
      message:          result.emailSent
        ? `OTP sent to ${result.email}. Check your inbox.`
        : `OTP generated for ${result.email}. (SMTP not configured — check server console for OTP in development.)`,
      email:            result.email,
      name:             result.name,
      expiresInSeconds: result.expiresInSeconds,
      emailSent:        result.emailSent,
      mongoConnected:   result.mongoConnected,
      // demoOtp intentionally NOT returned — prevents leaking OTP in network tab
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/verify-email-otp ──────────────────────────────────────────
// Body: { niatId, email?, otp, phone }
// Compares with bcrypt, tracks max attempts, issues JWT on success
router.post('/verify-email-otp', otpVerifyLimiter, async (req, res) => {
  try {
    const { niatId, email, otp, phone } = req.body;
    const result = await verifyEmailOtpService({ niatId, email, otp, phone });
    return res.status(200).json({
      success:        true,
      message:        'Email verified successfully.',
      student:        result.student,
      sessionToken:   result.sessionToken,
      mongoConnected: result.mongoConnected,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/lookup ─────────────────────────────────────────────────────
router.post('/lookup', async (req, res) => {
  try {
    const { phone, niatId } = req.body;
    const result = await lookupStudentService({ phone, niatId });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── GET /api/auth/students ────────────────────────────────────────────────────
router.get('/students', async (_req, res) => {
  try {
    const students = await getAllStudentsService();
    return res.status(200).json({ success: true, count: students.length, students });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/auth/store-student ──────────────────────────────────────────────
router.post('/store-student', async (req, res) => {
  try {
    const { name, niatId, phone, email, section, hallTicketNo, applicationId, department, batch } = req.body;
    const result = await storeStudentService({ name, niatId, phone, email, section, hallTicketNo, applicationId, department, batch });
    return res.status(200).json(result);
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// ── GET /api/auth/roster-stats ────────────────────────────────────────────────
router.get('/roster-stats', (_req, res) => {
  const stats = getRosterStats();
  return res.status(200).json({ success: true, ...stats });
});

export default router;
