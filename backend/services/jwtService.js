/**
 * jwtService.js
 * Issues and verifies short-lived JWT session tokens after OTP verification.
 *
 * Usage:
 *   const token = signSessionToken({ uid, niatId, phone, email });
 *   const payload = verifySessionToken(token);  // throws if invalid/expired
 */

import jwt from 'jsonwebtoken';

const JWT_SECRET  = process.env.JWT_SECRET  || 'niat_dev_jwt_secret_change_in_production';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '7d';

if (!process.env.JWT_SECRET) {
  console.warn(
    '[jwtService] ⚠️  JWT_SECRET is not set in backend/.env. ' +
    'Using insecure default — set a strong secret before deploying.'
  );
}

/**
 * Sign a session token for a verified student.
 * @param {object} payload - { uid, niatId, phone, email, name }
 */
export function signSessionToken(payload) {
  return jwt.sign(
    {
      uid:    payload.uid    || payload.firebaseUid || '',
      niatId: payload.niatId || '',
      phone:  payload.phone  || '',
      email:  payload.email  || '',
      name:   payload.name   || '',
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

/**
 * Verify and decode a session token.
 * Throws jwt.JsonWebTokenError / jwt.TokenExpiredError on failure.
 */
export function verifySessionToken(token) {
  return jwt.verify(token, JWT_SECRET);
}
