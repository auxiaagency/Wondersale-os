import { NextRequest } from "next/server";
import { otpVerifySchema, successResponse, errorResponse } from "@/lib/api";
import { djangoFetch } from "@/lib/django";
import { buildDjangoErrorResponse } from "@/lib/auth-proxy";

interface DjangoOtpVerifyResponse {
  message: string;
  mobile: string;
  purpose: "register" | "reset";
  action_token: string;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = otpVerifySchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0].message, 400, "INVALID_INPUT");
    }

    const { mobile, code, purpose } = parsed.data;

    const djangoRes = await djangoFetch<DjangoOtpVerifyResponse>("/auth/otp/verify/", {
      method: "POST",
      body: JSON.stringify({ mobile, code, purpose }),
    });

    return successResponse({
      mobile: djangoRes.mobile || mobile,
      purpose: djangoRes.purpose || purpose,
      actionToken: djangoRes.action_token,
      message: djangoRes.message || "OTP verified. Please set your password.",
    });
  } catch (error) {
    return buildDjangoErrorResponse(error, "Failed to verify OTP", "INVALID_OTP");
  }
}
