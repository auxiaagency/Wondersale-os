"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  HelpCircle,
  Clock,
  MessageCircle,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  X,
  ChevronRight,
  Edit2,
  Eye,
  EyeOff,
  Lock,
  CheckCircle2,
  Circle,
  UserPlus,
  LogIn,
} from "lucide-react";
import { GlobalHeader } from "@/components/layout/GlobalHeader";
import { StorefrontFooter } from "@/components/layout/StorefrontFooter";

type AuthMode = "login" | "register" | "forgot";
type OtpSubStep = "phone" | "otp" | "password";

function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export default function LoginPage() {
  const router = useRouter();

  // Default tab is Sign In ("login")
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [subStep, setSubStep] = useState<OtpSubStep>("phone");

  // Shared credentials state
  const [phoneNumber, setPhoneNumber] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // WhatsApp OTP state
  const [otp, setOtp] = useState(["", "", "", "", "", ""]);
  const [actionToken, setActionToken] = useState("");
  const [countdown, setCountdown] = useState(30);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [devOtpHint, setDevOtpHint] = useState("");
  const [showSwitchToLogin, setShowSwitchToLogin] = useState(false);
  const [showLegacySetupHint, setShowLegacySetupHint] = useState(false);

  const verifyingRef = useRef(false);

  // Countdown tick for OTP resend
  useEffect(() => {
    if (subStep !== "otp" || countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [subStep, countdown]);

  const clearFeedback = () => {
    setErrorMsg("");
    setInfoMsg("");
    setShowSwitchToLogin(false);
    setShowLegacySetupHint(false);
  };

  const switchMode = (nextMode: AuthMode, keepPhone = true) => {
    setAuthMode(nextMode);
    setSubStep("phone");
    if (!keepPhone) setPhoneNumber("");
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
    setOtp(["", "", "", "", "", ""]);
    setActionToken("");
    setDevOtpHint("");
    clearFeedback();
  };

  const completeAuthAndRedirect = (user: Record<string, unknown> | undefined) => {
    if (typeof window !== "undefined") {
      if (user) {
        localStorage.setItem("wondersale_user", JSON.stringify(user));
      }
      window.dispatchEvent(new Event("wondersale_auth_change"));
    }
    router.push("/account");
  };

  // ------------------------------------------------------------------
  // 1. Existing Account Password Login
  // ------------------------------------------------------------------
  const handlePasswordLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (loading) return;

    const cleanNumber = phoneNumber.replace(/\D/g, "");
    if (!/^[6-9]\d{9}$/.test(cleanNumber)) {
      setErrorMsg("Please enter a valid 10-digit Indian mobile number");
      return;
    }
    if (!password) {
      setErrorMsg("Please enter your password");
      return;
    }

    clearFeedback();
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mobile: cleanNumber, password }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        completeAuthAndRedirect(data.data?.user);
      } else {
        if (data.error?.details?.passwordNotSet) {
          setShowLegacySetupHint(true);
        }
        setErrorMsg(data.error?.message || "Invalid mobile number or password");
      }
    } catch {
      setErrorMsg("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // ------------------------------------------------------------------
  // 2. Request WhatsApp OTP (Register or Forgot Password)
  // ------------------------------------------------------------------
  const handleSendOtp = async (e?: React.FormEvent, explicitPurpose?: "register" | "reset") => {
    if (e) e.preventDefault();
    if (loading) return;

    const purpose: "register" | "reset" =
      explicitPurpose ?? (authMode === "forgot" ? "reset" : "register");

    const cleanNumber = phoneNumber.replace(/\D/g, "");
    if (!/^[6-9]\d{9}$/.test(cleanNumber)) {
      setErrorMsg("Please enter a valid 10-digit Indian mobile number");
      return;
    }

    clearFeedback();
    setLoading(true);
    try {
      const res = await fetch("/api/auth/otp/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mobile: cleanNumber, purpose }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSubStep("otp");
        setOtp(["", "", "", "", "", ""]);
        setDevOtpHint(data.data?.devOtp || "");
        setCountdown(data.data?.cooldownSeconds ?? 30);
        setInfoMsg(
          data.data?.deliveryUncertain
            ? "WhatsApp request timed out — your code may still arrive shortly."
            : "We've requested a 6-digit verification code on your WhatsApp."
        );
        setTimeout(() => {
          document.getElementById("otp-input-0")?.focus();
        }, 50);
      } else {
        const retryAfter = data.error?.details?.retryAfter;
        if (res.status === 429 && typeof retryAfter === "number") {
          setCountdown(retryAfter);
        }
        if (res.status === 409 && data.error?.details?.accountExists) {
          setShowSwitchToLogin(true);
        }
        setErrorMsg(data.error?.message || "Failed to request WhatsApp OTP");
      }
    } catch {
      setErrorMsg("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // ------------------------------------------------------------------
  // 3. Verify WhatsApp OTP -> Move to Create/Reset Password Step
  // ------------------------------------------------------------------
  const handleVerifyOtp = useCallback(
    async (overrideCode?: string) => {
      if (verifyingRef.current) return;
      const entered = overrideCode ?? otp.join("");
      if (!/^\d{6}$/.test(entered)) {
        setErrorMsg("Please enter the complete 6-digit OTP");
        return;
      }

      const purpose: "register" | "reset" = authMode === "forgot" ? "reset" : "register";
      const cleanNumber = phoneNumber.replace(/\D/g, "");

      verifyingRef.current = true;
      setLoading(true);
      clearFeedback();
      try {
        const res = await fetch("/api/auth/otp/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mobile: cleanNumber, code: entered, purpose }),
        });
        const data = await res.json();
        if (res.ok && data.success && data.data?.actionToken) {
          setActionToken(data.data.actionToken);
          setPassword("");
          setConfirmPassword("");
          setSubStep("password");
          setInfoMsg(
            purpose === "reset"
              ? "WhatsApp verified! Create a new password for your account."
              : "WhatsApp verified! Create a password to finish setting up your account."
          );
        } else {
          setErrorMsg(data.error?.message || "Invalid OTP code");
        }
      } catch {
        setErrorMsg("Verification failed. Please try again.");
      } finally {
        verifyingRef.current = false;
        setLoading(false);
      }
    },
    [otp, phoneNumber, authMode]
  );

  const handleOtpChange = (index: number, rawVal: string) => {
    const digitsOnly = rawVal.replace(/\D/g, "");
    if (!digitsOnly) {
      const nextOtp = [...otp];
      nextOtp[index] = "";
      setOtp(nextOtp);
      return;
    }

    if (digitsOnly.length > 1) {
      const pasted = digitsOnly.slice(0, 6).split("");
      const nextOtp = ["", "", "", "", "", ""];
      pasted.forEach((d, i) => {
        nextOtp[i] = d;
      });
      setOtp(nextOtp);
      const focusIdx = Math.min(pasted.length, 5);
      document.getElementById(`otp-input-${focusIdx}`)?.focus();
      if (pasted.length === 6) {
        void handleVerifyOtp(nextOtp.join(""));
      }
      return;
    }

    const nextOtp = [...otp];
    nextOtp[index] = digitsOnly;
    setOtp(nextOtp);

    if (index < 5) {
      document.getElementById(`otp-input-${index + 1}`)?.focus();
    } else if (nextOtp.every((d) => /^\d$/.test(d))) {
      void handleVerifyOtp(nextOtp.join(""));
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !otp[index] && index > 0) {
      document.getElementById(`otp-input-${index - 1}`)?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      void handleVerifyOtp();
    }
  };

  // ------------------------------------------------------------------
  // 4. Create or Reset Password
  // ------------------------------------------------------------------
  const hasMinLength = password.length >= 8;
  const hasLetterAndDigit = /[A-Za-z]/.test(password) && /\d/.test(password);
  const passwordsMatch = password.length > 0 && password === confirmPassword;

  const handleSubmitPasswordSetup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (loading) return;

    if (!hasMinLength || !hasLetterAndDigit) {
      setErrorMsg("Password must be at least 8 characters and include a letter and a number.");
      return;
    }
    if (!passwordsMatch) {
      setErrorMsg("Passwords do not match.");
      return;
    }

    const cleanNumber = phoneNumber.replace(/\D/g, "");
    const endpoint =
      authMode === "forgot" ? "/api/auth/password/reset" : "/api/auth/password/set";

    clearFeedback();
    setLoading(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mobile: cleanNumber,
          actionToken,
          password,
          confirmPassword,
          ...(authMode === "register" && fullName.trim() ? { name: fullName.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        completeAuthAndRedirect(data.data?.user);
      } else {
        setErrorMsg(data.error?.message || "Could not save password. Please try again.");
      }
    } catch {
      setErrorMsg("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6E9C8] text-[#680114] flex flex-col font-sans selection:bg-[#680114]/20 selection:text-[#680114] justify-between">
      {/* 1. GLOBAL HEADER & BREADCRUMBS */}
      <GlobalHeader />
      <div className="bg-[#F6E9C8] border-b-2 border-[#680114]/20">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 md:px-8 xl:px-12 py-2.5">
          <nav
            aria-label="Breadcrumb"
            className="flex items-center gap-1.5 text-xs sm:text-sm font-serif font-bold text-[#680114] whitespace-nowrap overflow-x-auto no-scrollbar"
          >
            <Link
              href="/"
              className="hover:text-[#88091E] flex items-center transition-colors shrink-0"
            >
              <span>Home</span>
            </Link>
            <ChevronRight className="w-3.5 h-3.5 opacity-60 shrink-0 text-[#680114]" />
            <span className="text-[#680114] font-extrabold shrink-0">Sign In / Register</span>
          </nav>
        </div>
      </div>

      {/* MAIN CONTENT AREA */}
      <main className="flex-1 w-full max-w-lg md:max-w-xl mx-auto px-3 sm:px-6 py-6 sm:py-8 md:py-14 flex flex-col justify-center">
        {/* LOGIN CREDENTIAL CARD */}
        <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl md:rounded-3xl p-4 sm:p-7 md:p-8 shadow-xs relative">
          {/* TOP MODE SWITCHER (Login vs Create Account) OR Forgot Back Header */}
          {authMode === "forgot" ? (
            <div className="mb-5">
              <button
                type="button"
                onClick={() => switchMode("login")}
                className="inline-flex items-center gap-1.5 text-xs font-serif font-bold text-[#680114] hover:text-[#88091E] mb-3 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Sign In</span>
              </button>
              <h1 className="font-serif font-extrabold text-xl sm:text-2xl md:text-3xl tracking-tight text-[#680114] leading-snug">
                Reset Password
              </h1>
              <p className="text-xs md:text-sm text-[#680114]/80 mt-1 leading-relaxed">
                Verify your mobile number via WhatsApp OTP to set a new password.
              </p>
            </div>
          ) : (
            <>
              <div className="mb-5">
                <h1 className="font-serif font-extrabold text-xl sm:text-2xl md:text-3xl tracking-tight text-[#680114] leading-snug">
                  {authMode === "login" ? "Sign In to Wondersale" : "Create New Account"}
                </h1>
                <p className="text-xs md:text-sm text-[#680114]/80 mt-1 leading-relaxed">
                  {authMode === "login"
                    ? "Sign in with your mobile number and password for express checkout & live order tracking."
                    : "Verify your WhatsApp number once and set a secure password for your account."}
                </p>
              </div>

              {/* Responsive 2-Tab Switcher (Login default) */}
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="grid grid-cols-2 gap-1.5 p-1 bg-[#E5D3A8] border-2 border-[#680114] rounded-xl mb-5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === "login"}
                  onClick={() => switchMode("login")}
                  className={`py-2.5 px-2 sm:px-3 rounded-lg font-serif font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    authMode === "login"
                      ? "bg-[#680114] text-[#F6E9C8] shadow-xs"
                      : "text-[#680114] hover:bg-[#F6E9C8]/60"
                  }`}
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Sign In</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === "register"}
                  onClick={() => switchMode("register")}
                  className={`py-2.5 px-2 sm:px-3 rounded-lg font-serif font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    authMode === "register"
                      ? "bg-[#680114] text-[#F6E9C8] shadow-xs"
                      : "text-[#680114] hover:bg-[#F6E9C8]/60"
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Create Account</span>
                </button>
              </div>
            </>
          )}

          {/* ========================================================== */}
          {/* MODE 1: EXISTING ACCOUNT LOGIN (Mobile + Password)         */}
          {/* ========================================================== */}
          {authMode === "login" && (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              {/* Mobile Number Box */}
              <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-4 shadow-xs">
                <label className="text-xs font-serif font-bold text-[#680114] block mb-2">
                  Mobile Number
                </label>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 px-2.5 sm:px-3 py-2.5 bg-[#F6E9C8] border-2 border-[#680114] rounded-xl text-xs font-serif font-bold text-[#680114] shrink-0">
                    <span>🇮🇳</span>
                    <span>+91</span>
                  </div>
                  <div className="flex-1 flex items-center justify-between bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 focus-within:ring-2 focus-within:ring-[#680114] transition-all min-w-0">
                    <input
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={10}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, "").slice(0, 10))}
                      placeholder="10-digit mobile number"
                      className="w-full bg-transparent p-0 text-sm font-semibold tracking-wide text-[#680114] placeholder-[#735A4A]/60 focus:outline-none border-none ring-0"
                    />
                    {phoneNumber && (
                      <button
                        type="button"
                        onClick={() => setPhoneNumber("")}
                        aria-label="Clear mobile number"
                        className="w-5 h-5 rounded-full flex items-center justify-center bg-[#E8D7B0] text-[#680114] hover:bg-[#680114] hover:text-[#F6E9C8] transition-colors cursor-pointer shrink-0 ml-1"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Password Box + Bottom-Right Forgot Password */}
              <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-4 shadow-xs">
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-serif font-bold text-[#680114] flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5" />
                    <span>Password</span>
                  </label>
                </div>
                <div className="flex items-center bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 focus-within:ring-2 focus-within:ring-[#680114] transition-all">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full bg-transparent p-0 text-sm font-semibold text-[#680114] placeholder-[#735A4A]/60 focus:outline-none border-none ring-0"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="p-1 text-[#680114]/75 hover:text-[#680114] transition-colors cursor-pointer shrink-0"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {/* Bottom-Right Forgot Password Button */}
                <div className="mt-2.5 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => switchMode("forgot", true)}
                    className="inline-flex items-center gap-1 text-xs font-serif font-bold text-[#680114] hover:text-[#88091E] underline underline-offset-2 py-1 px-1 cursor-pointer"
                  >
                    <span>Forgot Password?</span>
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div className="text-xs font-semibold text-white bg-[#DC2626] border border-[#991B1B] rounded-xl px-3 py-2.5 space-y-1.5">
                  <p className="flex items-start gap-1.5">
                    <span>{errorMsg}</span>
                  </p>
                  {showLegacySetupHint && (
                    <button
                      type="button"
                      onClick={() => switchMode("forgot", true)}
                      className="text-xs font-serif font-bold underline text-[#F6E9C8] cursor-pointer"
                    >
                      Set your password via WhatsApp OTP →
                    </button>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 px-4 bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] font-serif font-bold text-sm md:text-base rounded-xl border-2 border-[#680114] shadow-xs flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-70"
              >
                {loading ? (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#F6E9C8] border-t-transparent" />
                ) : (
                  <>
                    <span>Sign In</span>
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {/* ========================================================== */}
          {/* MODE 2 & 3: REGISTER or FORGOT PASSWORD (OTP -> Password)  */}
          {/* ========================================================== */}
          {(authMode === "register" || authMode === "forgot") && (
            <div className="space-y-4">
              {/* Step 1 & 2: Mobile Input */}
              {subStep !== "password" && (
                <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="text-xs font-serif font-bold text-[#680114] block">
                      Enter WhatsApp Mobile Number
                    </label>
                    <span className="inline-flex items-center gap-1 text-[10px] text-[#1E824C] font-bold shrink-0">
                      <MessageCircle className="h-3 w-3" />
                      WhatsApp OTP
                    </span>
                  </div>
                  <form onSubmit={(e) => handleSendOtp(e)} className="flex items-center gap-2">
                    <div className="flex items-center gap-1 px-2.5 sm:px-3 py-2.5 bg-[#F6E9C8] border-2 border-[#680114] rounded-xl text-xs font-serif font-bold text-[#680114] shrink-0">
                      <span>🇮🇳</span>
                      <span>+91</span>
                    </div>
                    <div className="flex-1 flex items-center justify-between bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 focus-within:ring-2 focus-within:ring-[#680114] transition-all min-w-0">
                      <input
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={phoneNumber}
                        disabled={subStep === "otp"}
                        onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, "").slice(0, 10))}
                        placeholder="10-digit WhatsApp number"
                        className="w-full bg-transparent p-0 text-sm font-semibold tracking-wide text-[#680114] placeholder-[#735A4A]/60 focus:outline-none border-none ring-0 disabled:opacity-70"
                      />
                      {phoneNumber && subStep === "phone" && (
                        <button
                          type="button"
                          onClick={() => setPhoneNumber("")}
                          aria-label="Clear field"
                          className="w-5 h-5 rounded-full flex items-center justify-center bg-[#E8D7B0] text-[#680114] hover:bg-[#680114] hover:text-[#F6E9C8] transition-colors cursor-pointer shrink-0 ml-1"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </form>
                  {subStep === "phone" && (
                    <p className="text-[11px] text-[#680114]/75 mt-2 flex items-center gap-1">
                      <MessageCircle className="h-3 w-3 text-[#1E824C] shrink-0" />
                      <span>Your 6-digit verification code will be sent on WhatsApp.</span>
                    </p>
                  )}
                </div>
              )}

              {/* Step 2: 6-digit WhatsApp OTP Box */}
              {subStep === "otp" && (
                <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-5 shadow-xs relative">
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex flex-col min-w-0">
                      <span className="text-xs font-serif font-bold text-[#680114]">
                        Enter 6-digit WhatsApp code for
                      </span>
                      <span className="text-xs font-semibold text-[#680114] mt-0.5 tracking-wide">
                        +91 {phoneNumber}
                      </span>
                      {infoMsg && (
                        <span className="text-[11px] text-[#1E824C] font-medium mt-1">
                          {infoMsg}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSubStep("phone");
                        setOtp(["", "", "", "", "", ""]);
                        clearFeedback();
                      }}
                      className="inline-flex items-center gap-1 text-xs font-serif font-bold text-[#680114] hover:bg-[#680114] hover:text-[#F6E9C8] px-2.5 py-1 bg-[#F6E9C8] border-2 border-[#680114] rounded-lg transition-all cursor-pointer shadow-2xs shrink-0"
                    >
                      <Edit2 className="h-3 w-3" />
                      <span>Edit</span>
                    </button>
                  </div>

                  {/* Mobile-Responsive 6-Digit Grid */}
                  <div className="grid grid-cols-6 gap-1.5 sm:gap-2.5 my-3">
                    {otp.map((digit, idx) => (
                      <input
                        key={idx}
                        id={`otp-input-${idx}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete={idx === 0 ? "one-time-code" : "off"}
                        maxLength={6}
                        value={digit}
                        onChange={(e) => handleOtpChange(idx, e.target.value)}
                        onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                        className="w-full h-11 sm:h-12 text-center rounded-xl font-bold text-base sm:text-lg text-[#680114] transition-all border-2 border-[#680114] bg-[#F6E9C8] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#680114]/30"
                      />
                    ))}
                  </div>

                  {/* Resend Timer & WhatsApp Resend */}
                  <div className="pt-2.5 border-t border-[#680114]/20 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-[#680114]/80 flex items-center gap-1 font-medium">
                      <Clock className="h-3.5 w-3.5 text-[#680114]/70 shrink-0" />
                      {countdown > 0 ? (
                        <>
                          Resend in{" "}
                          <strong className="text-[#680114] font-bold">
                            {formatCountdown(countdown)}
                          </strong>
                        </>
                      ) : devOtpHint ? (
                        `Dev OTP: ${devOtpHint}`
                      ) : (
                        "Didn't receive the code?"
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={countdown > 0 || loading}
                      onClick={() => handleSendOtp()}
                      className="inline-flex items-center gap-1 text-[11px] font-serif font-bold text-[#1E824C] bg-[#EAF7EE] px-2.5 py-1 rounded-full border-2 border-[#1E824C] hover:bg-[#1E824C] hover:text-white transition-all cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <MessageCircle className="h-3 w-3" />
                      <span>Resend via WhatsApp</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Step 3: Create / Reset Password Form */}
              {subStep === "password" && (
                <form onSubmit={handleSubmitPasswordSetup} className="space-y-3.5">
                  {infoMsg && (
                    <div className="text-xs font-medium text-[#1E824C] bg-[#EAF7EE] border border-[#1E824C]/40 rounded-xl px-3 py-2 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{infoMsg}</span>
                    </div>
                  )}

                  {authMode === "register" && (
                    <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-4 shadow-xs">
                      <label className="text-xs font-serif font-bold text-[#680114] block mb-2">
                        Full Name <span className="font-normal opacity-75">(Optional)</span>
                      </label>
                      <input
                        type="text"
                        autoComplete="name"
                        maxLength={100}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Enter your name"
                        className="w-full bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 text-sm font-semibold text-[#680114] placeholder-[#735A4A]/60 focus:outline-none focus:ring-2 focus:ring-[#680114]"
                      />
                    </div>
                  )}

                  <div className="bg-[#EFE0BC] border-2 border-[#680114] rounded-2xl p-3.5 sm:p-4 shadow-xs space-y-3">
                    <div>
                      <label className="text-xs font-serif font-bold text-[#680114] flex items-center gap-1.5 mb-2">
                        <Lock className="h-3.5 w-3.5" />
                        <span>{authMode === "forgot" ? "New Password" : "Create Password"}</span>
                      </label>
                      <div className="flex items-center bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 focus-within:ring-2 focus-within:ring-[#680114]">
                        <input
                          type={showPassword ? "text" : "password"}
                          autoComplete="new-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Minimum 8 characters"
                          className="w-full bg-transparent p-0 text-sm font-semibold text-[#680114] placeholder-[#735A4A]/60 focus:outline-none border-none ring-0"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? "Hide password" : "Show password"}
                          className="p-1 text-[#680114]/75 hover:text-[#680114] cursor-pointer shrink-0"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-serif font-bold text-[#680114] block mb-2">
                        Confirm Password
                      </label>
                      <div className="flex items-center bg-[#F6E9C8] border-2 border-[#680114] rounded-xl px-3 py-2 focus-within:ring-2 focus-within:ring-[#680114]">
                        <input
                          type={showConfirmPassword ? "text" : "password"}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter your password"
                          className="w-full bg-transparent p-0 text-sm font-semibold text-[#680114] placeholder-[#735A4A]/60 focus:outline-none border-none ring-0"
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                          className="p-1 text-[#680114]/75 hover:text-[#680114] cursor-pointer shrink-0"
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Live Password Rules Checklist */}
                    <div className="pt-1 space-y-1 text-[11px]">
                      <div
                        className={`flex items-center gap-1.5 font-medium ${
                          hasMinLength ? "text-[#1E824C]" : "text-[#680114]/70"
                        }`}
                      >
                        {hasMinLength ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Circle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>At least 8 characters</span>
                      </div>
                      <div
                        className={`flex items-center gap-1.5 font-medium ${
                          hasLetterAndDigit ? "text-[#1E824C]" : "text-[#680114]/70"
                        }`}
                      >
                        {hasLetterAndDigit ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Circle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>Includes at least 1 letter and 1 number</span>
                      </div>
                      <div
                        className={`flex items-center gap-1.5 font-medium ${
                          passwordsMatch ? "text-[#1E824C]" : "text-[#680114]/70"
                        }`}
                      >
                        {passwordsMatch ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Circle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>Passwords match</span>
                      </div>
                    </div>
                  </div>

                  {errorMsg && (
                    <p className="text-xs font-semibold text-white bg-[#DC2626] border border-[#991B1B] rounded-xl px-3 py-2 flex items-start gap-1.5">
                      <span>{errorMsg}</span>
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3.5 px-4 bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] font-serif font-bold text-sm md:text-base rounded-xl border-2 border-[#680114] shadow-xs flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-70"
                  >
                    {loading ? (
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#F6E9C8] border-t-transparent" />
                    ) : (
                      <>
                        <span>
                          {authMode === "forgot"
                            ? "Save New Password & Sign In"
                            : "Create Account & Sign In"}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* Error banner for phone / otp substeps */}
              {subStep !== "password" && errorMsg && (
                <div className="text-xs font-semibold text-white bg-[#DC2626] border border-[#991B1B] rounded-xl px-3 py-2.5 space-y-1.5">
                  <p className="flex items-start gap-1.5">
                    <span>{errorMsg}</span>
                  </p>
                  {showSwitchToLogin && (
                    <button
                      type="button"
                      onClick={() => switchMode("login", true)}
                      className="text-xs font-serif font-bold underline text-[#F6E9C8] cursor-pointer"
                    >
                      Switch to Sign In →
                    </button>
                  )}
                </div>
              )}

              {/* Primary CTA Button for phone / otp substeps */}
              {subStep !== "password" && (
                <button
                  type="button"
                  onClick={subStep === "otp" ? () => handleVerifyOtp() : () => handleSendOtp()}
                  disabled={loading}
                  className="w-full py-3.5 px-4 bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] font-serif font-bold text-sm md:text-base rounded-xl border-2 border-[#680114] shadow-xs flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-70"
                >
                  {loading ? (
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#F6E9C8] border-t-transparent" />
                  ) : subStep === "otp" ? (
                    <>
                      <span>Verify &amp; Continue</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  ) : (
                    <>
                      <span>Get WhatsApp Verification Code</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {/* TRUST & LEGAL CARD FOOTER */}
          <div className="mt-6 pt-5 border-t-2 border-[#680114]/20 text-center space-y-2.5">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F6E9C8] text-[10px] md:text-[11px] font-medium text-[#680114] border-2 border-[#680114]/30 shadow-2xs">
              <ShieldCheck className="h-3.5 w-3.5 text-[#1E824C] shrink-0" />
              <span>100% Secure authentication via official Meta WhatsApp API</span>
            </div>
            <p className="text-[10px] md:text-[11px] leading-relaxed text-[#680114]/80 max-w-sm mx-auto">
              By continuing, you agree to Wondersale&apos;s{" "}
              <Link href="/terms" className="underline hover:text-[#680114] font-semibold">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" className="underline hover:text-[#680114] font-semibold">
                Privacy Policy
              </Link>
              .
            </p>
            <div className="pt-1 text-[10px] md:text-[11px] text-[#680114] font-medium flex items-center justify-center gap-1.5">
              <HelpCircle className="h-3.5 w-3.5 shrink-0" />
              <span>Store Help Desk: 0755-4209999 (9 AM - 10 PM)</span>
            </div>
          </div>
        </div>
      </main>

      {/* DESKTOP FOOTER */}
      <div className="hidden md:block">
        <StorefrontFooter />
      </div>
    </div>
  );
}
