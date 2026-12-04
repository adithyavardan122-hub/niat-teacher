import React, { useState, useEffect, useRef } from 'react';
import { RecaptchaVerifier } from 'firebase/auth';
import { auth } from './firebase.js';
import {
  GraduationCap,
  Phone,
  User,
  ShieldCheck,
  Check,
  RefreshCw,
  IdCard,
  LogOut,
  ChevronRight,
  ArrowLeft,
  Lock,
  Mail,
  Smartphone,
} from './icons.jsx';
import { sendFirebasePhoneOtp } from './firebaseConfig.js';
import niatRosterData from './data/niatRoster.json';

// Instant O(1) client-side roster map for zero-latency NIAT ID auto-fill
const ROSTER_MAP = new Map(
  (Array.isArray(niatRosterData) ? niatRosterData : []).map((s) => [
    String(s.niatId || '').trim().toUpperCase(),
    s,
  ])
);

// Verification method choices: 'phone' | 'email'
const VERIFY_PHONE = 'phone';
const VERIFY_EMAIL = 'email';

export function StudentLogin({
  apiBaseUrl = '',
  currentStudent,
  onLoginSuccess,
  onLogout,
  onNavigateHome,
  isMandatoryBarrier = false,
}) {
  // ── OTP verification choice ────────────────────────────────────────────────
  const [otpChannel, setOtpChannel] = useState(VERIFY_PHONE); // 'phone' | 'email'
  const [step, setStep]             = useState('input');      // 'input' | 'otp'

  // ── Student fields (NIAT ID first -> auto-fills Name & Email -> user writes Phone)
  const [niatId, setNiatId]             = useState('');
  const [name, setName]                 = useState('');
  const [email, setEmail]               = useState('');
  const [phone, setPhone]               = useState('');
  const [section, setSection]           = useState('');
  const [hallTicketNo, setHallTicketNo] = useState('');
  const [applicationId, setApplicationId] = useState('');

  // ── Roster verification state ──────────────────────────────────────────────
  const [rosterChecking, setRosterChecking] = useState(false);
  const [rosterVerified, setRosterVerified] = useState(false);
  const [rosterCheckedId, setRosterCheckedId] = useState('');

  // ── OTP & UI state ─────────────────────────────────────────────────────────
  const [otpCode, setOtpCode]                       = useState('');
  const [resendTimer, setResendTimer]               = useState(0);
  const [confirmationResult, setConfirmationResult] = useState(null);
  const [loading, setLoading]                       = useState(false);
  const [errorMsg, setErrorMsg]                     = useState('');
  const [successMsg, setSuccessMsg]                 = useState('');

  const otpSentRef    = useRef(false);
  const verifierRef   = useRef(null);
  const isRenderedRef = useRef(false);
  const lookupTimerRef = useRef(null);

  // ── Misc ───────────────────────────────────────────────────────────────────
  const [mongoStatus, setMongoStatus]       = useState({ connected: false, checked: false });
  const [recentStudents, setRecentStudents] = useState([]);

  const rawApiUrl = (
    import.meta.env.VITE_API_URL ||
    import.meta.env.VITE_API_BASE_URL ||
    apiBaseUrl ||
    (import.meta.env.DEV ? '' : 'http://localhost:5000')
  ).replace(/\/+$/, '');

  const hasPlaceholderUrl = /your-backend\.onrender\.com/i.test(rawApiUrl);
  const API_URL = hasPlaceholderUrl && import.meta.env.DEV ? '' : rawApiUrl;

  /**
   * Safely parse JSON from a fetch Response, throwing a clear message if HTML
   * (e.g. <!DOCTYPE html> from a frontend/404/502 page) is returned.
   */
  const safeParseJson = async (res) => {
    const text = await res.text();
    if (!text) {
      throw new Error(`Backend returned an empty response (status ${res.status}).`);
    }
    try {
      return JSON.parse(text);
    } catch {
      const target = API_URL || window.location.origin;
      throw new Error(
        `Backend returned HTML instead of JSON (status ${res.status}) from ${target}. ` +
        `Check that the backend is running and VITE_API_URL points to your Render/Express backend URL.`
      );
    }
  };

  const RECAPTCHA_ENTERPRISE_SITE_KEY = '6LdlGj8uAAAAAMomRB55ETS3YnjbO-7R5CpDOsi3';

  /**
   * Execute Google reCAPTCHA Enterprise for the LOGIN action and return the token.
   */
  const executeRecaptchaEnterprise = async (action = 'LOGIN') => {
    if (typeof window === 'undefined' || !window.grecaptcha?.enterprise) {
      return null;
    }
    return new Promise((resolve) => {
      try {
        window.grecaptcha.enterprise.ready(async () => {
          try {
            const token = await window.grecaptcha.enterprise.execute(
              RECAPTCHA_ENTERPRISE_SITE_KEY,
              { action }
            );
            resolve(token);
          } catch (err) {
            console.warn('[reCAPTCHA Enterprise] execute error:', err);
            resolve(null);
          }
        });
      } catch {
        resolve(null);
      }
    });
  };

  // ── StrictMode-safe reCAPTCHA setup & cleanup ──────────────────────────────
  const setupRecaptcha = async () => {
    if (verifierRef.current) {
      try { verifierRef.current.clear(); } catch {}
      verifierRef.current = null;
      isRenderedRef.current = false;
    }

    const container = document.getElementById('recaptcha-container');
    if (container) container.innerHTML = '';

    verifierRef.current = new RecaptchaVerifier(
      auth,
      'recaptcha-container',
      {
        size: 'normal',
        callback: () => {},
        'expired-callback': () => {
          isRenderedRef.current = false;
          verifierRef.current = null;
        },
      }
    );

    await verifierRef.current.render();
    isRenderedRef.current = true;

    return verifierRef.current;
  };

  useEffect(() => {
    return () => {
      if (verifierRef.current) {
        try { verifierRef.current.clear(); } catch {}
        verifierRef.current = null;
        isRenderedRef.current = false;
      }
      if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);
    };
  }, []);

  // ── On mount: load DB status & recent students ─────────────────────────────
  useEffect(() => {
    checkMongoStatus();
    loadRecentStudents();
  }, []);

  // ── Resend OTP countdown ───────────────────────────────────────────────────
  useEffect(() => {
    if (resendTimer <= 0) return;
    const id = setInterval(() => setResendTimer((t) => Math.max(0, t - 1)), 1000);
    return () => clearInterval(id);
  }, [resendTimer]);

  // ── Switch OTP channel (Phone vs Email) ────────────────────────────────────
  const switchOtpChannel = (channel) => {
    setOtpChannel(channel);
    setErrorMsg('');
    setSuccessMsg('');
    setOtpCode('');
    setConfirmationResult(null);
    otpSentRef.current = false;
    if (verifierRef.current) {
      try { verifierRef.current.clear(); } catch {}
      verifierRef.current = null;
      isRenderedRef.current = false;
      const container = document.getElementById('recaptcha-container');
      if (container) container.innerHTML = '';
    }
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // API Helpers
  // ═══════════════════════════════════════════════════════════════════════════

  const checkMongoStatus = async () => {
    try {
      const res = await fetch(`${API_URL}/api/auth/status`);
      if (res.ok) {
        const data = await res.json();
        setMongoStatus({ connected: Boolean(data?.mongo?.connected), checked: true });
      } else {
        setMongoStatus({ connected: false, checked: true });
      }
    } catch {
      setMongoStatus({ connected: false, checked: true });
    }
  };

  const loadRecentStudents = async () => {
    try {
      const res = await fetch(`${API_URL}/api/auth/students`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.students)) setRecentStudents(data.students.slice(0, 5));
      }
    } catch {}
  };

  /**
   * Look up NIAT ID against the official student roster.
   * Instantly auto-fills Name, Email, Section, Hall Ticket from local roster,
   * and syncs any previously saved Phone number from the backend/MongoDB.
   */
  const lookupNiatId = async (rawId) => {
    const cleanId = String(rawId || '').trim().toUpperCase();
    if (cleanId.length < 10) {
      setRosterVerified(false);
      setRosterCheckedId('');
      return null;
    }

    const localMatch = ROSTER_MAP.get(cleanId);
    if (localMatch) {
      setRosterCheckedId(cleanId);
      setRosterVerified(true);
      setName(localMatch.name || '');
      setEmail(localMatch.email || '');
      setSection(localMatch.section || '');
      setHallTicketNo(localMatch.hallTicketNo || '');
      setApplicationId(localMatch.applicationId || '');
      setErrorMsg('');
    }

    setRosterChecking(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ niatId: cleanId }),
      });

      const data = await safeParseJson(res);
      setRosterCheckedId(cleanId);

      if (res.ok && data?.found && data?.allowed && data.student) {
        setRosterVerified(true);
        setName(data.student.name || '');
        setEmail(data.student.email || '');
        setSection(data.student.section || '');
        setHallTicketNo(data.student.hallTicketNo || '');
        setApplicationId(data.student.applicationId || '');
        if (data.student.phone && !phone) {
          setPhone(data.student.phone);
        }
        setErrorMsg('');
        return data.student;
      } else if (!localMatch) {
        setRosterVerified(false);
        setName('');
        setEmail('');
        setSection('');
        setHallTicketNo('');
        setApplicationId('');
        if (cleanId.length >= 11) {
          setErrorMsg(
            data?.message ||
              'NIAT ID not found in the official student list. Only listed NIAT students can log in.'
          );
        }
        return null;
      }
      return localMatch;
    } catch {
      if (localMatch) {
        return localMatch;
      }
      setRosterVerified(false);
      if (cleanId.length >= 11) {
        setErrorMsg('NIAT ID not found in the official student list.');
      }
      return null;
    } finally {
      setRosterChecking(false);
    }
  };

  const handleNiatIdChange = (val) => {
    const clean = val.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
    setNiatId(clean);
    setErrorMsg('');
    setSuccessMsg('');

    const instantMatch = ROSTER_MAP.get(clean);
    if (instantMatch) {
      setRosterCheckedId(clean);
      setRosterVerified(true);
      setName(instantMatch.name || '');
      setEmail(instantMatch.email || '');
      setSection(instantMatch.section || '');
      setHallTicketNo(instantMatch.hallTicketNo || '');
      setApplicationId(instantMatch.applicationId || '');
    } else if (clean !== rosterCheckedId) {
      setRosterVerified(false);
      setName('');
      setEmail('');
      setSection('');
      setHallTicketNo('');
      setApplicationId('');
    }

    if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);
    if (clean.length >= 10) {
      lookupTimerRef.current = setTimeout(() => {
        lookupNiatId(clean);
      }, 200);
    }
  };

  const handleQuickFill = (std) => {
    const id = (std.niatId || '').toUpperCase();
    setNiatId(id);
    if (std.phone) setPhone(std.phone);
    setErrorMsg('');
    lookupNiatId(id);
  };

  /**
   * Persist verified student into MongoDB / local backup and complete login.
   */
  const finalizePhoneLogin = async (firebaseUser, preloadedStudent) => {
    // If the backend already returned a full student object (from /verify-phone-token),
    // use it directly — no second fetch needed.
    if (preloadedStudent && preloadedStudent.niatId) {
      const finalStudent = {
        ...preloadedStudent,
        firebaseUid: firebaseUser?.uid || '',
      };
      setSuccessMsg('✓ Phone verified! Signing you in...');
      onLoginSuccess?.(finalStudent);
      loadRecentStudents();
      return;
    }

    // Legacy path: build from firebaseUser only (kept for compatibility)
    const idToken = await firebaseUser.getIdToken();
    const profileRes = await fetch(`${API_URL}/api/auth/profile`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    });
    const profileText = await profileRes.text();
    let profileData;
    try {
      profileData = JSON.parse(profileText);
    } catch {
      throw new Error(
        `Backend returned a non-JSON response (status ${profileRes.status}). Make sure the backend is running at ${API_URL}`
      );
    }
    if (!profileRes.ok) throw new Error(profileData?.message || `Backend error: ${profileRes.status}`);

    const cleanPhone  = phone.replace(/\D/g, '');
    const cleanName   = name.trim();
    const cleanNiatId = niatId.trim().toUpperCase();

    const storeRes = await fetch(`${API_URL}/api/auth/store-student`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: cleanPhone, name: cleanName, niatId: cleanNiatId, email, section, hallTicketNo, applicationId }),
    });

    const sb = await safeParseJson(storeRes);
    if (!storeRes.ok) throw new Error(sb?.error || 'Failed to store student record.');

    const finalStudent = {
      ...(sb?.student || {}),
      name:         sb?.student?.name || cleanName,
      niatId:       cleanNiatId,
      phone:        cleanPhone,
      email:        sb?.student?.email || email || '',
      section:      sb?.student?.section || section || '',
      hallTicketNo: sb?.student?.hallTicketNo || hallTicketNo || '',
      firebaseUid:  profileData?.user?.uid || firebaseUser.uid,
      phoneNumber:  profileData?.user?.phoneNumber || `+91${cleanPhone}`,
    };

    setSuccessMsg('✓ Signed in successfully!');
    onLoginSuccess?.(finalStudent);
    loadRecentStudents();
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // Send OTP (Phone OR Email)
  // ═══════════════════════════════════════════════════════════════════════════

  const handleSendOtp = async (e) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const cleanNiatId = niatId.trim().toUpperCase();
    if (!cleanNiatId || !cleanNiatId.startsWith('N')) {
      return setErrorMsg('Please enter a valid NIAT Student ID (e.g. N26H04A0015).');
    }

    // Ensure NIAT ID is verified against the official list
    if (!rosterVerified || rosterCheckedId !== cleanNiatId) {
      const found = await lookupNiatId(cleanNiatId);
      if (!found) {
        return setErrorMsg('Access denied: Only students in the official NIAT list can log in.');
      }
    }

    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length !== 10) {
      return setErrorMsg('Please enter your valid 10-digit mobile number.');
    }

    if (otpSentRef.current && resendTimer > 0) {
      return setErrorMsg(`Please wait ${resendTimer}s before resending.`);
    }

    setLoading(true);
    otpSentRef.current = false;

    try {
      if (otpChannel === VERIFY_PHONE) {
        // ── Choice 1: Phone Number SMS OTP via Firebase ──
        const appVerifier = await setupRecaptcha();
        const result = await sendFirebasePhoneOtp(`+91${cleanPhone}`, appVerifier);

        setConfirmationResult(result);
        otpSentRef.current = true;
        setSuccessMsg(`SMS OTP sent to +91 ${cleanPhone}.`);
        setStep('otp');
        setResendTimer(60);
      } else {
        // ── Choice 2: Email 6-Digit OTP via Backend (with reCAPTCHA Enterprise) ──
        const recaptchaToken = await executeRecaptchaEnterprise('LOGIN');
        const res = await fetch(`${API_URL}/api/auth/send-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            niatId: cleanNiatId,
            email,
            phone: cleanPhone,
            recaptchaToken,
          }),
        });

        const data = await safeParseJson(res);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Failed to send Email OTP.');
        }

        otpSentRef.current = true;
        setSuccessMsg(`6-digit OTP sent to ${data.email}. Check your inbox.`);
        setStep('otp');
        setResendTimer(60);
      }
    } catch (err) {
      console.error('[SendOTP]', err);
      if (verifierRef.current) {
        try { verifierRef.current.clear(); } catch {}
        verifierRef.current = null;
        isRenderedRef.current = false;
      }
      if (err.code === 'auth/billing-not-enabled') {
        setOtpChannel(VERIFY_EMAIL);
        setErrorMsg(
          'Firebase Phone SMS requires the Blaze billing plan. Switched to Email OTP — click "Send OTP to Email" to sign in free.'
        );
        return;
      }

      const msg =
        err.code === 'auth/invalid-phone-number' ? 'Invalid phone number. Enter a valid 10-digit Indian number.' :
        err.code === 'auth/too-many-requests'     ? 'Too many requests. Wait a few minutes and try again.' :
        err.code === 'auth/captcha-check-failed'  ? 'reCAPTCHA failed. Refresh and try again.' :
        err.code === 'auth/quota-exceeded'        ? 'SMS quota exceeded. Try Email OTP instead.' :
        err.message || 'Failed to send OTP. Please try again.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // Verify OTP (Phone OR Email)
  // ═══════════════════════════════════════════════════════════════════════════

  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    if (otpCode.trim().length !== 6) {
      return setErrorMsg('Please enter the full 6-digit OTP.');
    }

    setLoading(true);
    try {
      if (otpChannel === VERIFY_PHONE) {
        if (!confirmationResult) {
          throw new Error('OTP session expired. Go back and resend.');
        }

        // Step 1: Confirm OTP with Firebase
        const result = await confirmationResult.confirm(otpCode.trim());
        const firebaseUser = result.user;

        // Step 2: Get Firebase ID token
        const idToken = await firebaseUser.getIdToken();

        // Step 3: Send token + student details to backend → get NIAT JWT back
        const cleanPhone  = phone.replace(/\D/g, '');
        const cleanNiatId = niatId.trim().toUpperCase();

        const verifyRes = await fetch(`${API_URL}/api/auth/verify-phone-token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            name,
            niatId: cleanNiatId,
            phone: cleanPhone,
            email,
            section,
            hallTicketNo,
            applicationId,
          }),
        });

        const verifyData = await safeParseJson(verifyRes);

        if (!verifyRes.ok || !verifyData?.success) {
          throw new Error(verifyData?.error || `Backend error: ${verifyRes.status}`);
        }

        // Step 4: Save JWT session token
        if (verifyData.sessionToken) {
          localStorage.setItem('niat_session_token', verifyData.sessionToken);
        }

        await finalizePhoneLogin(firebaseUser, verifyData.student);

      } else {
        // ── Verify Email 6-Digit OTP via backend ──────────────────────────────
        const cleanPhone  = phone.replace(/\D/g, '');
        const cleanNiatId = niatId.trim().toUpperCase();

        const res = await fetch(`${API_URL}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            niatId: cleanNiatId,
            email,
            otp: otpCode.trim(),
            phone: cleanPhone,
          }),
        });

        const data = await safeParseJson(res);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Email OTP verification failed.');
        }

        // Save JWT session token
        if (data.sessionToken) {
          localStorage.setItem('niat_session_token', data.sessionToken);
        }

        setSuccessMsg('✓ Email verified! Signing you in...');
        onLoginSuccess?.(data.student);
        loadRecentStudents();
      }
    } catch (err) {
      console.error('[VerifyOTP]', err);
      const msg =
        err.code === 'auth/invalid-verification-code' ? 'Incorrect OTP. Check the SMS code.' :
        err.code === 'auth/code-expired'              ? 'OTP expired. Go back and request a new one.' :
        err.code === 'auth/session-expired'           ? 'Session expired. Go back and resend OTP.' :
        err.message || 'OTP verification failed.';
      setErrorMsg(msg);
      if (err.code === 'auth/code-expired' || err.code === 'auth/session-expired') {
        setConfirmationResult(null);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleBackToInput = () => {
    setOtpCode('');
    setConfirmationResult(null);
    otpSentRef.current = false;
    setStep('input');
    setErrorMsg('');
    setSuccessMsg('');
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // RENDER: Already Logged In
  // ═══════════════════════════════════════════════════════════════════════════

  if (currentStudent) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 bg-slate-50">
        <div className="w-full max-w-lg bg-white p-6 sm:p-8 rounded-2xl border border-slate-200 shadow-lg">
          <div className="flex items-center justify-between pb-5 border-b border-slate-200">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center">
                <ShieldCheck className="w-6 h-6 text-emerald-600" />
              </div>
              <div>
                <span className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">Verified Student</span>
                <h2 className="text-xl font-bold text-slate-900">Account Active</h2>
              </div>
            </div>
            {currentStudent.section && (
              <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
                {currentStudent.section}
              </span>
            )}
          </div>

          <div className="my-6 p-5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Student Name</span>
                <h3 className="text-lg font-bold text-slate-900">{currentStudent.name}</h3>
              </div>
              <div className="text-right shrink-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">NIAT Student ID</span>
                <p className="text-sm font-mono font-bold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
                  {currentStudent.niatId}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-200 text-xs">
              {currentStudent.phone && (
                <div>
                  <span className="text-slate-500">Mobile Number:</span>
                  <p className="font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-500" />
                    +91 {currentStudent.phone}
                  </p>
                </div>
              )}
              {currentStudent.email && (
                <div>
                  <span className="text-slate-500">Registered Email:</span>
                  <p className="font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5 break-all">
                    <Mail className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    {currentStudent.email}
                  </p>
                </div>
              )}
              <div>
                <span className="text-slate-500">Department:</span>
                <p className="font-semibold text-slate-900 mt-0.5">
                  {currentStudent.department || 'B.Tech AI & Data Science'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button
              onClick={onNavigateHome}
              className="flex-1 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Access Learning & Doubts</span>
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              onClick={onLogout}
              className="py-3 px-4 rounded-xl bg-white hover:bg-red-50 hover:border-red-300 hover:text-red-700 border border-slate-300 text-slate-700 font-semibold text-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // RENDER: Login Form (White Block Theme — Starts with NIAT ID -> Auto-fill Name & Email -> Phone -> OTP Choice)
  // ═══════════════════════════════════════════════════════════════════════════

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 bg-slate-50 relative min-h-[calc(100vh-60px)]">
      <div className="w-full max-w-md bg-white p-6 sm:p-8 rounded-2xl border border-slate-200 shadow-xl relative z-10">

        {/* ── Top badge ─────────────────────────────────────────────────── */}
        <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-200 text-xs">
          <div className="flex items-center gap-2">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span className="text-slate-900 font-bold tracking-wide">NIAT Academic Portal</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
              Roster Protected
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
              {mongoStatus.checked ? (mongoStatus.connected ? 'MongoDB ✓' : 'Local Fallback') : 'MongoDB...'}
            </span>
          </div>
        </div>

        {/* ── Mandatory barrier notice ───────────────────────────────────── */}
        {isMandatoryBarrier && (
          <div className="mb-5 p-3 rounded-xl bg-blue-50 border border-blue-200 text-slate-700 text-xs flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-slate-900">Authorized NIAT Students Only</p>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Enter your NIAT Student ID to auto-load your profile, enter your mobile number, and verify via Phone or Email OTP.
              </p>
            </div>
          </div>
        )}

        {/* ── Branding ──────────────────────────────────────────────────── */}
        <div className="text-center mb-5">
          <div className="w-13 h-13 mx-auto rounded-xl bg-blue-600 flex items-center justify-center shadow-md mb-3">
            <GraduationCap className="w-7 h-7 text-white" />
          </div>
          <h2 className="text-2xl font-black tracking-tight text-slate-900">
            Student <span className="text-blue-600">Portal Login</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Start with your NIAT ID • Verify via Phone or Email OTP
          </p>
        </div>

        {/* ── Error / Success alerts ─────────────────────────────────────── */}
        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2">
            <span className="font-bold text-red-600 mt-0.5 shrink-0">!</span>
            <span>{errorMsg}</span>
          </div>
        )}
        {successMsg && (
          <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            STEP 1: NIAT ID -> AUTO-FILL NAME & EMAIL -> PHONE -> OTP CHOICE
        ══════════════════════════════════════════════════════════════════ */}
        {step === 'input' && (
          <form onSubmit={handleSendOtp} className="space-y-4">

            {/* 1. NIAT ID (FIRST FIELD) */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <IdCard className="w-3.5 h-3.5 text-blue-600" />
                  1. NIAT Student ID
                </label>
                <span className="text-[10px] text-blue-700 font-mono bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                  e.g. N26H04A0015
                </span>
              </div>
              <div className="relative flex gap-2">
                <input
                  type="text"
                  value={niatId}
                  onChange={(e) => handleNiatIdChange(e.target.value)}
                  placeholder="N26H04A0015"
                  autoFocus
                  required
                  className="flex-1 px-4 py-2.5 rounded-xl bg-white border border-slate-300 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 text-sm font-mono tracking-wider text-slate-900 placeholder-slate-400 uppercase transition-all outline-none"
                />
                <button
                  type="button"
                  onClick={() => lookupNiatId(niatId)}
                  disabled={rosterChecking || niatId.length < 10}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-xs font-semibold text-slate-800 transition-all cursor-pointer disabled:opacity-50"
                >
                  {rosterChecking ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Check'}
                </button>
              </div>

              {rosterVerified && (
                <div className="mt-2 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Verified Student ({section || 'NIAT'})
                  </span>
                  {hallTicketNo && <span className="font-mono text-emerald-700">HT: {hallTicketNo}</span>}
                </div>
              )}
            </div>

            {/* 2. Student Name (AUTO-FILLED FROM LIST) */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-blue-600" />
                2. Student Full Name
                <span className="text-[10px] font-normal text-slate-500">(Auto-filled)</span>
              </label>
              <input
                type="text"
                value={name}
                readOnly
                placeholder="Auto-fills when NIAT ID is entered"
                required
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium text-slate-900 placeholder-slate-400 outline-none cursor-not-allowed"
              />
            </div>

            {/* 3. Student Email (AUTO-FILLED FROM LIST) */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-blue-600" />
                3. Registered Email
                <span className="text-[10px] font-normal text-slate-500">(Auto-filled)</span>
              </label>
              <input
                type="email"
                value={email}
                readOnly
                placeholder="Auto-fills from official NIAT list"
                required
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium text-slate-900 placeholder-slate-400 outline-none cursor-not-allowed"
              />
            </div>

            {/* 4. Mobile Number (WRITTEN BY USER) */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-emerald-600" />
                4. Mobile Number (+91)
              </label>
              <div className="flex rounded-xl bg-white border border-slate-300 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/20 overflow-hidden transition-all">
                <span className="px-3.5 py-2.5 bg-slate-100 text-slate-800 text-sm font-semibold border-r border-slate-300 flex items-center">
                  +91
                </span>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value.replace(/\D/g, '').slice(0, 10));
                    setErrorMsg('');
                  }}
                  placeholder="Enter your 10-digit mobile number"
                  maxLength={10}
                  required
                  className="w-full px-4 py-2.5 bg-transparent text-sm text-slate-900 placeholder-slate-400 outline-none"
                />
              </div>
            </div>

            {/* 5. OTP Verification Choice: Phone Number OTP vs Email OTP */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-2">
                5. Choose OTP Verification Method
              </label>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 border border-slate-200">
                <button
                  type="button"
                  onClick={() => switchOtpChannel(VERIFY_PHONE)}
                  className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    otpChannel === VERIFY_PHONE
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Phone OTP
                </button>
                <button
                  type="button"
                  onClick={() => switchOtpChannel(VERIFY_EMAIL)}
                  className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    otpChannel === VERIFY_EMAIL
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  Email OTP
                </button>
              </div>
            </div>

            {/* reCAPTCHA widget container (shown when Phone OTP is selected) */}
            {otpChannel === VERIFY_PHONE && (
              <div className="flex justify-center my-2 overflow-hidden rounded-lg">
                <div id="recaptcha-container"></div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !rosterVerified || phone.replace(/\D/g, '').length !== 10}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Sending OTP...</span>
                </>
              ) : otpChannel === VERIFY_PHONE ? (
                <>
                  <Smartphone className="w-4 h-4" />
                  <span>Send OTP to Mobile</span>
                  <ChevronRight className="w-4 h-4 ml-1" />
                </>
              ) : (
                <>
                  <Mail className="w-4 h-4" />
                  <span>Send OTP to Email</span>
                  <ChevronRight className="w-4 h-4 ml-1" />
                </>
              )}
            </button>

            <RecentStudents list={recentStudents} onFill={handleQuickFill} />
          </form>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            STEP 2: ENTER 6-DIGIT OTP (PHONE OR EMAIL)
        ══════════════════════════════════════════════════════════════════ */}
        {step === 'otp' && (
          <form onSubmit={handleVerifyOtp} className="space-y-5">

            {/* Target info */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">
                  {otpChannel === VERIFY_PHONE ? 'SMS OTP sent to' : 'Email OTP sent to'}
                </p>
                <p className="text-sm font-bold text-slate-900 truncate">
                  {otpChannel === VERIFY_PHONE ? `+91 ${phone}` : email}
                </p>
                <p className="text-[11px] text-blue-700 font-mono mt-0.5 truncate">
                  {niatId} • {name}
                </p>
              </div>
              <button
                type="button"
                onClick={handleBackToInput}
                className="text-xs text-blue-600 hover:text-blue-800 underline cursor-pointer shrink-0 font-semibold"
              >
                Change
              </button>
            </div>

            {/* OTP input */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-2 text-center">
                Enter 6-Digit OTP
              </label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={otpCode}
                onChange={(e) => { setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setErrorMsg(''); }}
                placeholder="• • • • • •"
                maxLength={6}
                autoFocus
                required
                className="w-full text-center tracking-[0.5em] font-mono text-2xl py-3 rounded-xl bg-white border border-slate-300 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 text-slate-900 placeholder-slate-400 transition-all outline-none"
              />
              <p className="text-[11px] text-slate-500 text-center mt-1.5">
                {otpChannel === VERIFY_PHONE
                  ? 'Check your SMS for the 6-digit verification code.'
                  : `Check ${email} for the 6-digit verification code.`}
              </p>
            </div>

            {/* Back / Resend */}
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={handleBackToInput}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer font-medium"
              >
                <ArrowLeft className="w-3.5 h-3.5" />Back
              </button>
              {resendTimer > 0 ? (
                <span className="text-slate-500">Resend in {resendTimer}s</span>
              ) : (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleBackToInput}
                  className="text-blue-600 hover:text-blue-800 font-semibold cursor-pointer disabled:text-slate-400"
                >
                  Resend OTP
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={loading || otpCode.length !== 6}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {loading ? (
                <><RefreshCw className="w-4 h-4 animate-spin" /><span>Verifying...</span></>
              ) : (
                <><ShieldCheck className="w-4 h-4 text-emerald-300" /><span>Verify OTP & Sign In</span></>
              )}
            </button>
          </form>
        )}

      </div>
    </div>
  );
}

function RecentStudents({ list, onFill }) {
  if (!list.length) return null;
  return (
    <div className="pt-4 border-t border-slate-200">
      <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block mb-2">
        Recent Students:
      </span>
      <div className="flex flex-wrap gap-1.5">
        {list.map((std, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => onFill(std)}
            className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 hover:border-blue-400 text-[11px] text-slate-700 hover:text-slate-900 transition-all cursor-pointer flex items-center gap-1"
          >
            <span className="text-blue-700 font-mono font-semibold">{std.niatId}</span>
            <span className="truncate max-w-[90px]">{std.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
