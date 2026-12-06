import { NextRequest } from "next/server";
import { passwordLoginSchema, errorResponse } from "@/lib/api";
import { djangoFetch } from "@/lib/django";
import {
  DjangoAuthSessionResponse,
  getTrustedForwardHeaders,
  buildAuthenticatedResponse,
  buildDjangoErrorResponse,
} from "@/lib/auth-proxy";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = passwordLoginSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0].message, 400, "INVALID_INPUT");
    }

    const { mobile, password } = parsed.data;
    const djangoRes = await djangoFetch<DjangoAuthSessionResponse>("/auth/login/", {
      method: "POST",
      headers: getTrustedForwardHeaders(request),
      body: JSON.stringify({ mobile, password }),
    });

    return buildAuthenticatedResponse(djangoRes, mobile);
  } catch (error) {
    return buildDjangoErrorResponse(error, "Failed to sign in", "INVALID_CREDENTIALS");
  }
}
