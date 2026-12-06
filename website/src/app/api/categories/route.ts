import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api";

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/$/, "");

export async function GET() {
  try {
    const res = await fetch(`${API_BASE}/api/inventory/categories/`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Backend returned status ${res.status}`);
    }
    const rawCategories = await res.json();
    const categories = Array.isArray(rawCategories)
      ? rawCategories
          .filter((c: { is_active?: boolean }) => c.is_active !== false)
          .sort(
            (a: { display_order?: number; position?: number }, b: { display_order?: number; position?: number }) =>
              (a.display_order ?? a.position ?? 0) - (b.display_order ?? b.position ?? 0)
          )
      : rawCategories;
    return successResponse(categories);
  } catch (error) {
    return errorResponse("Failed to fetch categories from backend", 500, "INTERNAL_ERROR", error);
  }
}
