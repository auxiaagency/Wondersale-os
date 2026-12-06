import { NextRequest } from "next/server";
import { passwordActionSchema, errorResponse } from "@/lib/api";
import { djangoFetch } from "@/lib/django";
import {
  DjangoAuthSessionResponse,
  buildAuthenticatedResponse,
  buildDjangoErrorResponse,
} from "@/lib/auth-proxy";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = passwordActionSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0].message, 400, "INVALID_PASSWORD");
    }

    const { mobile, actionToken, password, confirmPassword, name } = parsed.data;
    const djangoRes = await djangoFetch<DjangoAuthSessionResponse>("/auth/password/set/", {
      method: "POST",
      body: JSON.stringify({
        mobile,
        action_token: actionToken,
        password,
        confirm_password: confirmPassword,
        ...(name ? { name } : {}),
      }),
    });

    return buildAuthenticatedResponse(djangoRes, mobile, 201);
  } catch (error) {
    return buildDjangoErrorResponse(error, "Failed to create account password", "PASSWORD_SET_FAILED");
  }
}
