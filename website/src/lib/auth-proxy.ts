import { NextRequest, NextResponse } from "next/server";
import { DjangoApiError } from "@/lib/django";

export interface DjangoAuthSessionResponse {
  message: string;
  token: string;
  customer: {
    id: number;
    mobile: string;
    name?: string;
    email?: string;
    [key: string]: unknown;
  };
}

export function getTrustedForwardHeaders(request: NextRequest): Record<string, string> {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const clientIp = forwardedFor
    ? forwardedFor.split(",")[0].trim()
    : request.headers.get("x-real-ip")?.trim() || "unknown";
  const proxySecret = process.env.INTERNAL_PROXY_SECRET || "";
  return {
    "X-Client-IP": clientIp,
    ...(proxySecret ? { "X-Internal-Secret": proxySecret } : {}),
  };
}

export function buildAuthenticatedResponse(
  djangoRes: DjangoAuthSessionResponse,
  fallbackMobile: string,
  status = 200
): NextResponse {
  const response = NextResponse.json(
    {
      success: true,
      data: {
        user: {
          ...djangoRes.customer,
          mobile: djangoRes.customer?.mobile || fallbackMobile,
          role: "CUSTOMER",
        },
        message: djangoRes.message || "Authenticated successfully",
      },
    },
    { status }
  );

  if (djangoRes.token) {
    response.cookies.set("wondersale_token", djangoRes.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }

  return response;
}

export function buildDjangoErrorResponse(
  error: unknown,
  fallbackMessage: string,
  defaultCode = "AUTH_ERROR"
): NextResponse {
  if (error instanceof DjangoApiError) {
    const retryAfter =
      typeof error.data?.retry_after === "number" ? error.data.retry_after : undefined;
    const accountExists = Boolean(error.data?.account_exists);
    const accountNotFound = Boolean(error.data?.account_not_found);
    const passwordNotSet = Boolean(error.data?.password_not_set);

    const code =
      error.status === 429
        ? "RATE_LIMITED"
        : accountExists
        ? "ACCOUNT_EXISTS"
        : accountNotFound
        ? "ACCOUNT_NOT_FOUND"
        : passwordNotSet
        ? "PASSWORD_NOT_SET"
        : defaultCode;

    return NextResponse.json(
      {
        success: false,
        error: {
          code,
          message: error.message,
          details: {
            ...(retryAfter !== undefined ? { retryAfter } : {}),
            ...(accountExists ? { accountExists: true } : {}),
            ...(accountNotFound ? { accountNotFound: true } : {}),
            ...(passwordNotSet ? { passwordNotSet: true } : {}),
          },
        },
      },
      {
        status: error.status,
        ...(retryAfter !== undefined ? { headers: { "Retry-After": String(retryAfter) } } : {}),
      }
    );
  }

  return NextResponse.json(
    {
      success: false,
      error: { code: "INTERNAL_ERROR", message: fallbackMessage },
    },
    { status: 500 }
  );
}
