'use client';

import React, { useState } from 'react';
import {
  Shield,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  UserCheck,
} from 'lucide-react';

const ROLE_DESTINATIONS: Record<string, string> = {
  ADMIN: '/admin',
  COORDINATOR: '/coordinator',
  JUDGE: '/judge',
  PARTICIPANT: '/participant',
};

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [requiresVerification, setRequiresVerification] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [verificationRoom, setVerificationRoom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeSessionConflict, setActiveSessionConflict] = useState<{
    ipAddress: string;
    userAgent: string;
    createdAtUtc: string;
  } | null>(null);

  const submitLogin = async (replaceExistingSession: boolean = false) => {
    if (loading) return;
    const cleanUsername = username.trim();
    const cleanPassword = password.replace(/\s+$/, '');
    if (cleanUsername !== username) setUsername(cleanUsername);
    if (cleanPassword !== password) setPassword(cleanPassword);
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanUsername,
          password: cleanPassword,
          mfaCode: requiresMfa ? mfaCode : undefined,
          verificationCode: requiresVerification ? verificationCode : undefined,
          replaceExistingSession,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.status === 'ACTIVE_SESSION_EXISTS') {
        setActiveSessionConflict(
          data.existingSession || {
            ipAddress: 'Unknown',
            userAgent: 'Another device',
            createdAtUtc: new Date().toISOString(),
          }
        );
        return;
      }

      if (data.status === 'VERIFICATION_REQUIRED') {
        setRequiresVerification(true);
        setVerificationRoom(data.roomName || 'Assigned Room');
        setMfaCode('');
        return;
      }

      if (data.status === 'MFA_REQUIRED') {
        setRequiresMfa(true);
        if (!res.ok) setError(data.message || 'Enter a valid authenticator code.');
        return;
      }

      const destination = ROLE_DESTINATIONS[data.role];
      if (res.ok && data.status === 'AUTHENTICATED' && destination) {
        window.location.href = destination;
        return;
      }

      setActiveSessionConflict(null);
      setError(data.message || 'Unable to sign in. Please try again.');
    } catch {
      setError('Unable to reach the sign-in service. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitLogin(false);
  };

  return (
    <div className="login-page-container">
      {/* ========================================================================= */}
      {/* 1. LAYER 1: HIGH-RES CAMPUS BACKGROUND (CLEAN STRAIGHT SPLIT AT 60%)       */}
      {/* ========================================================================= */}
      <div className="login-bg-layer" aria-hidden="true">
        <img
          src="/campus-highres.jpg"
          alt="Manipal Institute of Commerce, Finance & Economics campus, Bengaluru"
          className="login-bg-image"
        />
        <div className="login-bg-overlay" />
      </div>

      {/* ========================================================================= */}
      {/* 2. LAYER 2: FOREGROUND CONTENT (TWO-COLUMN DESKTOP, RESPONSIVE STACK)     */}
      {/* ========================================================================= */}
      <div className="login-foreground">
        {/* Left Area: Commercium 3.0 in Sky */}
        <div className="login-branding-area">
          <div className="login-heading-box">
            <h1 className="login-heading">
              Commercium <span className="login-heading-accent">3.0</span>
            </h1>
            <div className="login-heading-underline" />
          </div>
        </div>

        {/* Right Area: Manipal Logo + Login Card */}
        <div className="login-card-area">
          {/* Manipal Institute Logo on the Right */}
          <div className="login-right-logo-box">
            <img
              src="/mahe-micfe-logo-color.png"
              alt="Manipal Institute of Commerce, Finance & Economics, Bengaluru — Inspired by Life"
              className="login-right-logo"
            />
          </div>

          <div className="login-card">
              {/* Top Accent Dash */}
              <div className="login-card-dash" />

              {/* Heading */}
              <h2 className="login-welcome-title">
                Welcome<span style={{ color: '#ea580c' }}>.</span>
              </h2>
              <p className="login-welcome-desc">
                Sign in with your credentials to access your event portal.
              </p>

            {error && (
              <div
                style={{
                  marginTop: '14px',
                  borderRadius: '12px',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  background: 'rgba(239, 68, 68, 0.1)',
                  padding: '10px 12px',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: '#dc2626',
                }}
              >
                {error}
              </div>
            )}

            {activeSessionConflict ? (
              <div className="login-form">
                <div
                  style={{
                    borderRadius: '16px',
                    border: '1px solid rgba(249, 115, 22, 0.35)',
                    background: 'rgba(249, 115, 22, 0.1)',
                    padding: '16px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Shield className="h-4 w-4" style={{ color: '#ea580c' }} />
                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#1c1917' }}>
                      Already Logged In on Another Device
                    </span>
                  </div>
                  <p style={{ marginTop: '6px', fontSize: '12px', lineHeight: 1.5, color: '#57534e' }}>
                    Participants can only be logged in on <strong>one device at a time</strong>. Choose where you want to stay logged in:
                  </p>
                  <div style={{ marginTop: '8px', fontSize: '11px', color: '#78716c' }}>
                    Active session: {activeSessionConflict.userAgent.slice(0, 60)} (started{' '}
                    {new Date(activeSessionConflict.createdAtUtc).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    )
                  </div>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void submitLogin(true)}
                  className="login-btn"
                  style={{ marginTop: '4px' }}
                >
                  {loading ? 'Switching Device…' : 'Log in here & log out other device'}
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setActiveSessionConflict(null);
                    setPassword('');
                    setVerificationCode('');
                    setRequiresVerification(false);
                    setError(null);
                  }}
                  style={{
                    width: '100%',
                    minHeight: '44px',
                    padding: '10px 14px',
                    borderRadius: '11px',
                    border: '1px solid #e7dfd5',
                    background: '#f5f0e8',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#57534e',
                    cursor: 'pointer',
                  }}
                >
                  Stay logged in on other device
                </button>
              </div>
            ) : requiresVerification ? (
              <form onSubmit={handleSubmit} className="login-form">
                <div
                  style={{
                    borderRadius: '16px',
                    border: '1px solid rgba(249, 115, 22, 0.3)',
                    background: 'rgba(249, 115, 22, 0.1)',
                    padding: '14px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <UserCheck className="h-4 w-4 shrink-0" style={{ color: '#ea580c' }} />
                    <span style={{ fontSize: '12px', fontWeight: 600, color: '#1c1917' }}>
                      Desk Verification Required
                    </span>
                  </div>
                  <p style={{ marginTop: '4px', fontSize: '12px', lineHeight: 1.4, color: '#78716c' }}>
                    Please request your 6-digit one-time code from your room coordinator at desk ({verificationRoom}).
                  </p>
                </div>

                <input
                  type="text"
                  required
                  maxLength={6}
                  autoFocus
                  inputMode="numeric"
                  aria-label="Desk verification code"
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="849201"
                  className="login-input"
                  style={{
                    textAlign: 'center',
                    fontFamily: 'monospace',
                    fontSize: '20px',
                    letterSpacing: '0.25em',
                    padding: '0 14px',
                  }}
                />

                {requiresMfa && (
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    aria-label="Authenticator code"
                    placeholder="Current authenticator code"
                    required
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                    className="login-input"
                  />
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', paddingTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setRequiresVerification(false);
                      setVerificationCode('');
                      setRequiresMfa(false);
                      setMfaCode('');
                      setPassword('');
                      setError(null);
                    }}
                    style={{
                      flex: '1 1 120px',
                      minHeight: '44px',
                      padding: '0 12px',
                      borderRadius: '11px',
                      border: '1px solid #e7dfd5',
                      background: '#f5f0e8',
                      fontSize: '12px',
                      fontWeight: 600,
                      color: '#57534e',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Change Account
                  </button>
                  <button
                    type="submit"
                    disabled={loading || verificationCode.length !== 6}
                    className="login-btn"
                    style={{ flex: '1 1 120px', marginTop: 0, minHeight: '44px', padding: '0 12px', whiteSpace: 'nowrap' }}
                  >
                    {loading ? 'Verifying…' : 'Verify & Enter'}
                  </button>
                </div>

              </form>
            ) : (
              <form onSubmit={handleSubmit} className="login-form">
                {/* Email / Identifier */}
                <div className="login-input-wrap">
                  <span className="login-icon">
                    <Mail className="h-4 w-4" />
                  </span>
                  <input
                    name="username"
                    type="email"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="you@commercium.io"
                    aria-label="Email address"
                    autoComplete="username"
                    className="login-input"
                  />
                </div>

                {/* Password */}
                <div className="login-input-wrap">
                  <span className="login-icon">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={() => setPassword((prev) => prev.replace(/\s+$/, ''))}
                    placeholder="Password"
                    aria-label="Password"
                    autoComplete="current-password"
                    className={`login-input ${!showPassword ? 'login-input-pwd' : ''}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="login-eye"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {/* TOTP MFA */}
                {requiresMfa && (
                  <div
                    style={{
                      borderRadius: '12px',
                      border: '1px solid rgba(249, 115, 22, 0.3)',
                      background: 'rgba(249, 115, 22, 0.1)',
                      padding: '12px',
                    }}
                  >
                    <label
                      style={{
                        display: 'block',
                        fontSize: '10px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: '#ea580c',
                      }}
                    >
                      6-Digit Authenticator Code (TOTP)
                    </label>
                    <input
                      type="text"
                      maxLength={6}
                      placeholder="000000"
                      aria-label="Authenticator code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                      style={{
                        marginTop: '6px',
                        height: '36px',
                        width: '100%',
                        borderRadius: '8px',
                        border: '1px solid #e7dfd5',
                        background: '#ffffff',
                        textAlign: 'center',
                        fontFamily: 'monospace',
                        fontSize: '16px',
                        letterSpacing: '0.15em',
                        outline: 'none',
                      }}
                    />
                  </div>
                )}

                {/* Submit Button */}
                <button
                  type="submit"
                  disabled={loading}
                  className="login-btn"
                >
                  <span>{loading ? 'Signing in…' : 'Sign in'}</span>
                  {!loading && <ArrowRight className="h-3.5 w-3.5" />}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
