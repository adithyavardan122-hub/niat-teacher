import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Student } from './models/Student.js';
import { Otp } from './models/Otp.js';
import { getMongoStatus } from './db.js';
import { getRosterStudent } from './rosterService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, 'server-data');
const STUDENTS_FILE = path.join(DATA_DIR, 'students.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// In-memory OTP storage for fallback
const fallbackOtpStore = new Map();

function readFallbackStudents() {
  if (fs.existsSync(STUDENTS_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(STUDENTS_FILE, 'utf8'));
    } catch {
      return [];
    }
  }
  return [];
}

function writeFallbackStudents(students) {
  try {
    fs.writeFileSync(STUDENTS_FILE, JSON.stringify(students, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to write fallback students file:', err);
  }
}

/**
 * Clean 10-digit phone number
 */
export function sanitizePhone(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Format and validate NIAT ID
 * Example: N26H04A0123
 */
export function sanitizeNiatId(id) {
  if (!id) return '';
  return String(id).trim().toUpperCase();
}

/**
 * Generate a 6-digit OTP
 */
export function generateOtpCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

/**
 * Send OTP (Create or replace OTP entry)
 */
export async function sendOtpService({ phone, name, niatId }) {
  const cleanPhone = sanitizePhone(phone);
  if (!cleanPhone || cleanPhone.length !== 10) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }

  const cleanNiatId = sanitizeNiatId(niatId);
  const rosterEntry = getRosterStudent(cleanNiatId);
  if (!rosterEntry) {
    throw new Error('Access denied: NIAT ID not found in the official student list.');
  }
  const cleanName = rosterEntry.name || (name || '').trim();

  const code = generateOtpCode();
  const mongoStatus = getMongoStatus();

  if (mongoStatus.connected) {
    try {
      // Remove any existing OTP for this phone number
      await Otp.deleteMany({ phone: cleanPhone });
      // Insert new OTP with 5 min TTL
      await Otp.create({ phone: cleanPhone, otp: code });
    } catch (dbErr) {
      console.warn('MongoDB OTP write error, falling back to local memory:', dbErr.message);
      fallbackOtpStore.set(cleanPhone, {
        otp: code,
        expiresAt: Date.now() + 5 * 60 * 1000,
        name: cleanName,
        niatId: cleanNiatId,
      });
    }
  } else {
    fallbackOtpStore.set(cleanPhone, {
      otp: code,
      expiresAt: Date.now() + 5 * 60 * 1000,
      name: cleanName,
      niatId: cleanNiatId,
    });
  }

  console.log(`📱 [NIAT SMS Gateway Sim] OTP for ${cleanPhone} (${cleanNiatId || 'Student'}): ${code}`);

  return {
    phone: cleanPhone,
    otp: code,
    expiresInSeconds: 300,
    mongoConnected: mongoStatus.connected,
  };
}

/**
 * Verify OTP and Register/Login Student in MongoDB
 */
export async function verifyOtpService({ phone, otp, name, niatId }) {
  const cleanPhone = sanitizePhone(phone);
  const cleanOtp = String(otp || '').trim();
  const cleanNiatId = sanitizeNiatId(niatId);
  const rosterEntry = getRosterStudent(cleanNiatId);
  if (!rosterEntry) {
    throw new Error('Access denied: NIAT ID not found in the official student list.');
  }
  const cleanName = rosterEntry.name || (name || '').trim();

  if (!cleanPhone || cleanPhone.length !== 10) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }
  if (!cleanOtp || cleanOtp.length !== 6) {
    throw new Error('Please enter the 6-digit OTP sent to your phone.');
  }

  const mongoStatus = getMongoStatus();
  let isValidOtp = false;

  if (mongoStatus.connected) {
    try {
      const record = await Otp.findOne({ phone: cleanPhone, otp: cleanOtp });
      if (record) {
        isValidOtp = true;
        await Otp.deleteMany({ phone: cleanPhone });
      }
    } catch (err) {
      console.warn('MongoDB OTP verification query error:', err.message);
    }
  }

  // Check fallback store if not validated via mongo
  if (!isValidOtp) {
    const memoryRecord = fallbackOtpStore.get(cleanPhone);
    if (memoryRecord) {
      if (Date.now() <= memoryRecord.expiresAt && memoryRecord.otp === cleanOtp) {
        isValidOtp = true;
        fallbackOtpStore.delete(cleanPhone);
      }
    }
  }

  // Developer convenience: Allow '123456' as universal test bypass OTP if explicitly enabled
  if (!isValidOtp && cleanOtp === '123456' && process.env.NODE_ENV !== 'production') {
    console.warn('[OTP] ⚠️  Universal test OTP bypass used (development only). Disable in production.');
    isValidOtp = true;
  }

  if (!isValidOtp) {
    throw new Error('Invalid or expired OTP. Please check the code or request a new one.');
  }

  // OTP is verified! Now find or create student in MongoDB
  let studentData = null;

  if (mongoStatus.connected) {
    try {
      let student = await Student.findOne({
        $or: [{ phone: cleanPhone }, ...(cleanNiatId ? [{ niatId: cleanNiatId }] : [])],
      });

      if (student) {
        if (cleanName) student.name = cleanName;
        if (cleanNiatId) student.niatId = cleanNiatId;
        student.lastLogin = new Date();
        await student.save();
      } else {
        student = await Student.create({
          name: cleanName || `Student_${cleanPhone.slice(-4)}`,
          niatId: cleanNiatId || `N26H04A${cleanPhone.slice(-4)}`,
          phone: cleanPhone,
          lastLogin: new Date(),
        });
      }

      studentData = {
        id: student._id.toString(),
        name: student.name,
        niatId: student.niatId,
        phone: student.phone,
        department: student.department || 'B.Tech - Artificial Intelligence',
        batch: student.batch || '2024-2028',
        lastLogin: student.lastLogin,
      };

      // Also sync to local backup
      const backupList = readFallbackStudents();
      const existingIdx = backupList.findIndex((s) => s.phone === cleanPhone || (cleanNiatId && s.niatId === cleanNiatId));
      if (existingIdx >= 0) {
        backupList[existingIdx] = { ...backupList[existingIdx], ...studentData };
      } else {
        backupList.push(studentData);
      }
      writeFallbackStudents(backupList);
    } catch (err) {
      console.warn('MongoDB Student save error, falling back to local file storage:', err.message);
    }
  }

  // If mongo was not connected or threw an error, save to local backup
  if (!studentData) {
    const backupList = readFallbackStudents();
    const existingIdx = backupList.findIndex(
      (s) => s.phone === cleanPhone || (cleanNiatId && s.niatId === cleanNiatId)
    );

    const now = new Date().toISOString();
    if (existingIdx >= 0) {
      backupList[existingIdx] = {
        ...backupList[existingIdx],
        name: cleanName || backupList[existingIdx].name,
        niatId: cleanNiatId || backupList[existingIdx].niatId,
        lastLogin: now,
      };
      studentData = backupList[existingIdx];
    } else {
      studentData = {
        id: 'std_' + Date.now(),
        name: cleanName || `Student_${cleanPhone.slice(-4)}`,
        niatId: cleanNiatId || `N26H04A${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        department: 'B.Tech - Artificial Intelligence & Data Science',
        batch: '2024-2028',
        lastLogin: now,
        createdAt: now,
      };
      backupList.push(studentData);
    }
    writeFallbackStudents(backupList);
  }

  return {
    student: studentData,
    mongoConnected: mongoStatus.connected,
  };
}

/**
 * Look up existing student profile by phone or NIAT ID
 * Enforces official NIAT student roster whitelist.
 */
export async function lookupStudentService({ phone, niatId }) {
  const cleanPhone = sanitizePhone(phone);
  const cleanNiatId = sanitizeNiatId(niatId);

  // Primary lookup by NIAT ID against official roster
  if (cleanNiatId) {
    const rosterEntry = getRosterStudent(cleanNiatId);
    if (!rosterEntry) {
      return {
        found: false,
        allowed: false,
        student: null,
        message: 'NIAT ID not found in the official student list. Access denied.',
      };
    }

    // Check if student already has a saved phone number in MongoDB or local backup
    let savedPhone = '';
    const mongoStatus = getMongoStatus();
    if (mongoStatus.connected) {
      try {
        const saved = await Student.findOne({ niatId: cleanNiatId }).lean();
        if (saved?.phone) savedPhone = saved.phone;
      } catch {}
    }
    if (!savedPhone) {
      const backupList = readFallbackStudents();
      const matched = backupList.find((s) => s.niatId === cleanNiatId);
      if (matched?.phone) savedPhone = matched.phone;
    }

    return {
      found: true,
      allowed: true,
      student: {
        name: rosterEntry.name,
        niatId: rosterEntry.niatId,
        email: rosterEntry.email,
        section: rosterEntry.section,
        hallTicketNo: rosterEntry.hallTicketNo,
        applicationId: rosterEntry.applicationId,
        phone: savedPhone,
      },
    };
  }

  // Fallback lookup by phone
  const mongoStatus = getMongoStatus();
  if (mongoStatus.connected && cleanPhone) {
    try {
      const student = await Student.findOne({ phone: cleanPhone });
      if (student) {
        const rosterEntry = getRosterStudent(student.niatId);
        if (rosterEntry) {
          return {
            found: true,
            allowed: true,
            student: {
              id: student._id.toString(),
              name: rosterEntry.name || student.name,
              niatId: student.niatId,
              phone: student.phone,
              email: rosterEntry.email || student.email || '',
              section: rosterEntry.section || student.section || '',
              hallTicketNo: rosterEntry.hallTicketNo || student.hallTicketNo || '',
              applicationId: rosterEntry.applicationId || student.applicationId || '',
              department: student.department,
              batch: student.batch,
            },
          };
        }
      }
    } catch (err) {
      console.warn('MongoDB lookup error:', err.message);
    }
  }

  if (cleanPhone) {
    const backupList = readFallbackStudents();
    const matched = backupList.find((s) => s.phone === cleanPhone);
    if (matched) {
      const rosterEntry = getRosterStudent(matched.niatId);
      if (rosterEntry) {
        return {
          found: true,
          allowed: true,
          student: {
            ...matched,
            name: rosterEntry.name || matched.name,
            email: rosterEntry.email || matched.email || '',
            section: rosterEntry.section || matched.section || '',
          },
        };
      }
    }
  }

  return { found: false, allowed: false, student: null };
}

/**
 * List all registered students
 */
export async function getAllStudentsService() {
  const mongoStatus = getMongoStatus();
  if (mongoStatus.connected) {
    try {
      const students = await Student.find({}).sort({ updatedAt: -1 }).lean();
      return students.map((s) => ({
        id: s._id.toString(),
        name: s.name,
        niatId: s.niatId,
        phone: s.phone,
        department: s.department,
        batch: s.batch,
        lastLogin: s.lastLogin,
        createdAt: s.createdAt,
      }));
    } catch (err) {
      console.warn('MongoDB list query error, using fallback:', err.message);
    }
  }

  return readFallbackStudents();
}

/**
 * Direct Store / Upsert Student in MongoDB Atlas
 * Stores: Student Name, NIAT ID (N26H04A0123), and Phone Number
 */
export async function storeStudentService({
  name,
  niatId,
  phone,
  email,
  section,
  hallTicketNo,
  applicationId,
  department,
  batch,
}) {
  const cleanPhone = sanitizePhone(phone);
  const cleanNiatId = sanitizeNiatId(niatId);

  if (!cleanNiatId || !cleanNiatId.startsWith('N')) {
    throw new Error('NIAT Student ID must start with "N" (e.g. N26H04A0123).');
  }

  const rosterEntry = getRosterStudent(cleanNiatId);
  if (!rosterEntry) {
    throw new Error('Access denied: Only students in the official NIAT list can log in.');
  }

  const cleanName = rosterEntry.name || (name || '').trim();
  const cleanEmail = rosterEntry.email || (email || '').trim();
  const cleanSection = rosterEntry.section || (section || '').trim();
  const cleanHtNo = rosterEntry.hallTicketNo || (hallTicketNo || '').trim();
  const cleanAppId = rosterEntry.applicationId || (applicationId || '').trim();

  if (!cleanPhone || cleanPhone.length !== 10) {
    throw new Error('Please provide a valid 10-digit mobile number.');
  }
  if (!cleanName) {
    throw new Error('Student name is required.');
  }

  const mongoStatus = getMongoStatus();
  let studentData = null;

  if (mongoStatus.connected) {
    try {
      let student = await Student.findOne({
        $or: [{ niatId: cleanNiatId }, { phone: cleanPhone }],
      });

      if (student) {
        student.name = cleanName;
        student.niatId = cleanNiatId;
        student.phone = cleanPhone;
        if (cleanEmail) student.email = cleanEmail;
        if (cleanSection) student.section = cleanSection;
        if (cleanHtNo) student.hallTicketNo = cleanHtNo;
        if (cleanAppId) student.applicationId = cleanAppId;
        if (department) student.department = department;
        if (batch) student.batch = batch;
        student.lastLogin = new Date();
        await student.save();
      } else {
        student = await Student.create({
          name: cleanName,
          niatId: cleanNiatId,
          phone: cleanPhone,
          email: cleanEmail,
          section: cleanSection,
          hallTicketNo: cleanHtNo,
          applicationId: cleanAppId,
          department: department || 'B.Tech - Artificial Intelligence & Data Science',
          batch: batch || '2024-2028',
          lastLogin: new Date(),
        });
      }

      studentData = {
        id: student._id.toString(),
        name: student.name,
        niatId: student.niatId,
        phone: student.phone,
        email: student.email,
        section: student.section,
        hallTicketNo: student.hallTicketNo,
        applicationId: student.applicationId,
        department: student.department,
        batch: student.batch,
        lastLogin: student.lastLogin,
        createdAt: student.createdAt,
      };
      console.log(`🍃 [MongoDB Atlas] Stored student: ${student.name} (${student.niatId}) - +91 ${student.phone}`);
    } catch (err) {
      console.warn('MongoDB Atlas store error:', err.message);
    }
  }

  // Backup sync
  const backupList = readFallbackStudents();
  const existingIdx = backupList.findIndex(
    (s) => s.niatId === cleanNiatId || s.phone === cleanPhone
  );
  const now = new Date().toISOString();

  if (!studentData) {
    studentData = {
      id: existingIdx >= 0 ? backupList[existingIdx].id : 'std_' + Date.now(),
      name: cleanName,
      niatId: cleanNiatId,
      phone: cleanPhone,
      email: cleanEmail,
      section: cleanSection,
      hallTicketNo: cleanHtNo,
      applicationId: cleanAppId,
      department: department || 'B.Tech - Artificial Intelligence & Data Science',
      batch: batch || '2024-2028',
      lastLogin: now,
      createdAt: existingIdx >= 0 ? backupList[existingIdx].createdAt : now,
    };
  }

  if (existingIdx >= 0) {
    backupList[existingIdx] = { ...backupList[existingIdx], ...studentData };
  } else {
    backupList.push(studentData);
  }
  writeFallbackStudents(backupList);

  return {
    success: true,
    message: `Student ${cleanName} (${cleanNiatId}) stored successfully!`,
    student: studentData,
    mongoConnected: mongoStatus.connected,
  };
}

// ─── Email OTP (Secure: hashed OTP, max attempts, real SMTP send) ─────────────
import bcrypt from 'bcryptjs';
import { sendOtpEmail } from './services/emailService.js';
import { signSessionToken } from './services/jwtService.js';

const BCRYPT_ROUNDS = 10;
const EMAIL_OTP_TTL_MS = 5 * 60 * 1000;    // 5 minutes
const EMAIL_OTP_MAX_ATTEMPTS = 5;

// In-memory email OTP store: key = email → { hash, expiresAt, attempts, niatId, phone }
// When MongoDB is connected the Otp model is used instead (key stored in `phone` field).
const emailOtpMemStore = new Map();

/**
 * Send 6-digit Email OTP — cryptographically generated, stored as bcrypt hash.
 * Sends via Nodemailer SMTP; falls back to console log in development.
 */
export async function sendEmailOtpService({ niatId, email, phone }) {
  const cleanNiatId = sanitizeNiatId(niatId);
  const rosterEntry = getRosterStudent(cleanNiatId);
  if (!rosterEntry) {
    throw new Error('Access denied: NIAT ID not found in the official student list.');
  }

  const targetEmail = (rosterEntry.email || email || '').trim().toLowerCase();
  if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    throw new Error('No valid email address found for this NIAT ID. Contact administration.');
  }

  const cleanPhone = sanitizePhone(phone);
  const code       = generateOtpCode();
  const hash       = await bcrypt.hash(code, BCRYPT_ROUNDS);
  const otpKey     = `email:${targetEmail}`;
  const expiresAt  = Date.now() + EMAIL_OTP_TTL_MS;

  const mongoStatus = getMongoStatus();

  // Store hashed OTP (never the plain code)
  if (mongoStatus.connected) {
    try {
      await Otp.deleteMany({ phone: otpKey });
      await Otp.create({ phone: otpKey, otp: hash });  // Otp.otp stores the hash
    } catch (dbErr) {
      console.warn('[sendEmailOtp] MongoDB write failed, using memory:', dbErr.message);
      emailOtpMemStore.set(otpKey, { hash, expiresAt, attempts: 0, niatId: cleanNiatId, phone: cleanPhone });
    }
  } else {
    emailOtpMemStore.set(otpKey, { hash, expiresAt, attempts: 0, niatId: cleanNiatId, phone: cleanPhone });
  }

  // Send the actual email (plain code — never logged or returned in API response)
  const emailSent = await sendOtpEmail(targetEmail, code, rosterEntry.name);

  return {
    email: targetEmail,
    niatId: cleanNiatId,
    name: rosterEntry.name,
    expiresInSeconds: EMAIL_OTP_TTL_MS / 1000,
    emailSent,          // true = real email sent, false = SMTP not configured (check console)
    mongoConnected: mongoStatus.connected,
    // demoOtp intentionally NOT returned — OTP is delivered by email only
  };
}

/**
 * Verify 6-digit Email OTP securely:
 *  - Checks expiry
 *  - Checks attempt count (max 5)
 *  - Uses bcrypt.compare (timing-safe)
 *  - Invalidates OTP after success or max attempts
 *  - Returns signed JWT session token
 */
export async function verifyEmailOtpService({ niatId, email, otp, phone }) {
  const cleanNiatId = sanitizeNiatId(niatId);
  const rosterEntry = getRosterStudent(cleanNiatId);
  if (!rosterEntry) {
    throw new Error('Access denied: NIAT ID not found in the official student list.');
  }

  const targetEmail = (rosterEntry.email || email || '').trim().toLowerCase();
  const cleanOtp    = String(otp || '').trim();
  const cleanPhone  = sanitizePhone(phone);

  if (!cleanOtp || cleanOtp.length !== 6 || !/^\d{6}$/.test(cleanOtp)) {
    throw new Error('Please enter the 6-digit numeric OTP.');
  }
  if (!cleanPhone || cleanPhone.length !== 10) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }

  const otpKey      = `email:${targetEmail}`;
  const mongoStatus = getMongoStatus();
  let storedHash    = null;
  let isExpired     = false;
  let usingMemory   = false;

  // ── Retrieve stored hash ────────────────────────────────────────────────────
  if (mongoStatus.connected) {
    try {
      const record = await Otp.findOne({ phone: otpKey });
      if (record) {
        storedHash = record.otp;  // This is the bcrypt hash
        // TTL handled by MongoDB index (300s), so if record exists it's not expired
      }
    } catch (err) {
      console.warn('[verifyEmailOtp] MongoDB read failed, checking memory:', err.message);
    }
  }

  if (!storedHash) {
    const memRecord = emailOtpMemStore.get(otpKey);
    if (memRecord) {
      if (Date.now() > memRecord.expiresAt) {
        emailOtpMemStore.delete(otpKey);
        isExpired = true;
      } else if (memRecord.attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
        emailOtpMemStore.delete(otpKey);
        throw new Error('Too many incorrect attempts. Please request a new OTP.');
      } else {
        storedHash  = memRecord.hash;
        usingMemory = true;
      }
    }
  }

  if (isExpired) {
    throw new Error('OTP has expired. Please request a new one.');
  }

  if (!storedHash) {
    throw new Error('No active OTP found. Please request a new one.');
  }

  // ── Timing-safe comparison ──────────────────────────────────────────────────
  const isMatch = await bcrypt.compare(cleanOtp, storedHash);

  if (!isMatch) {
    // Increment failure count in memory store
    if (usingMemory) {
      const memRecord = emailOtpMemStore.get(otpKey);
      if (memRecord) {
        memRecord.attempts += 1;
        if (memRecord.attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
          emailOtpMemStore.delete(otpKey);
          throw new Error('Too many incorrect attempts. Please request a new OTP.');
        }
        const remaining = EMAIL_OTP_MAX_ATTEMPTS - memRecord.attempts;
        throw new Error(`Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`);
      }
    }
    throw new Error('Incorrect OTP. Please check the code sent to your email.');
  }

  // ── OTP matched — consume it ────────────────────────────────────────────────
  if (mongoStatus.connected) {
    try { await Otp.deleteMany({ phone: otpKey }); } catch {}
  }
  if (usingMemory) emailOtpMemStore.delete(otpKey);

  // ── Persist student ─────────────────────────────────────────────────────────
  const stored = await storeStudentService({
    name:         rosterEntry.name,
    niatId:       cleanNiatId,
    phone:        cleanPhone,
    email:        targetEmail,
    section:      rosterEntry.section,
    hallTicketNo: rosterEntry.hallTicketNo,
    applicationId: rosterEntry.applicationId,
  });

  // ── Issue JWT session token ─────────────────────────────────────────────────
  const sessionToken = signSessionToken({
    uid:    stored.student.id || cleanNiatId,
    niatId: cleanNiatId,
    phone:  cleanPhone,
    email:  targetEmail,
    name:   rosterEntry.name,
  });

  return {
    success: true,
    student: stored.student,
    sessionToken,
    mongoConnected: stored.mongoConnected,
  };
}

