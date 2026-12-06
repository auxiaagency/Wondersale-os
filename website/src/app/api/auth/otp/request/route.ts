import { NextRequest } from "next/server";
import { otpRequestSchema, successResponse, errorResponse } from "@/lib/api";
import { djangoFetch } from "@/lib/django";
import { getTrustedForwardHeaders, buildDjangoErrorResponse } from "@/lib/auth-proxy";
import { logger } from "@/lib/logger";

interface DjangoOtpRequestResponse {
  message: string;
  mobile: string;
  purpose?: "register" | "reset";
  expires_in_seconds?: number;
  cooldown_seconds?: number;
  channel?: string;
  delivery_uncertain?: boolean;
  dev_otp?: string;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = otpRequestSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0].message, 400, "INVALID_MOBILE");
    }

    const { mobile, purpose } = parsed.data;

    const djangoRes = await djangoFetch<DjangoOtpRequestResponse>("/auth/otp/request/", {
      method: "POST",
      headers: getTrustedForwardHeaders(request),
      body: JSON.stringify({ mobile, purpose }),
    });

    logger.info("WhatsApp OTP requested", {
      mobile: `${mobile.slice(0, 2)}******${mobile.slice(8)}`,
      purpose,
      channel: djangoRes.channel || "whatsapp",
      deliveryUncertain: Boolean(djangoRes.delivery_uncertain),
    });

    return successResponse({
      mobile: djangoRes.mobile || mobile,
      purpose: djangoRes.purpose || purpose,
      message: djangoRes.message || "Verification code requested on WhatsApp.",
      expiresInSeconds: djangoRes.expires_in_seconds ?? 300,
      cooldownSeconds: djangoRes.cooldown_seconds ?? 30,
      channel: djangoRes.channel || "whatsapp",
      deliveryUncertain: Boolean(djangoRes.delivery_uncertain),
      ...(djangoRes.dev_otp ? { devOtp: djangoRes.dev_otp } : {}),
    });
  } catch (error) {
    return buildDjangoErrorResponse(
      error,
      "Failed to request WhatsApp verification code",
      "OTP_REQUEST_FAILED"
    );
  }
}
