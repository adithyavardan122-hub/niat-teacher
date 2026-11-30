/**
 * verifySession.js
 * Express middleware that accepts either:
 *   1. A NIAT JWT session token  (Authorization: Bearer <jwt>)
 *   2. A Firebase ID token       (Authorization: Bearer <firebase-token>)
 *
 * Sets req.user = { uid, niatId, phone, email, name } on success.
 */

import { verifySessionToken } from '../services/jwtService.js';
import { firebaseAuth } from '../config/firebaseAdmin.js';

export const verifySession = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      message: 'Authorization token missing.',
    });
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ success: false, message: 'Token is empty.' });
  }

  // ── Try JWT first (issued by NIAT backend after OTP verification) ──────────
  try {
    const payload = verifySessionToken(token);
    req.user = payload;
    return next();
  } catch {
    // Not a NIAT JWT — try Firebase ID token next
  }

  // ── Try Firebase ID token (issued by Firebase after Phone Auth) ───────────
  try {
    const decoded = await firebaseAuth.verifyIdToken(token);
    req.user = {
      uid:    decoded.uid,
      phone:  decoded.phone_number || decoded.phoneNumber || '',
      email:  decoded.email || '',
      name:   decoded.name  || '',
      niatId: decoded.niatId || '',
    };
    return next();
  } catch (err) {
    console.error('[verifySession] Token verification failed:', err.message);

    if (err.code === 'auth/id-token-expired') {
      return res.status(401).json({ success: false, message: 'Token expired. Please log in again.' });
    }
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
};
