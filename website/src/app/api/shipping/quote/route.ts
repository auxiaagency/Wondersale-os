import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api";
import { djangoFetch } from "@/lib/django";
import { calculateLocalWeightQuote } from "@/lib/shipping-brackets";

interface DjangoShippingQuoteResponse {
  zone: string;
  bracket_key: string;
  bracket_label: string;
  bracket_min_grams: number;
  bracket_max_grams: number;
  current_weight_grams: number;
  remaining_headroom_grams: number;
  utilization_percent: number;
  shipping_fee: number;
  next_bracket_label: string | null;
  next_bracket_fee: number | null;
  potential_extra_fee_saved: number;
  suggestions: Array<{
    id: number;
    uid: string;
    name: string;
    selling_price: string;
    mrp: string;
    weight: string | number;
    quantity: number;
    in_stock: boolean;
    primary_image_url: string | null;
  }>;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const pincode = String(body?.pincode || "462001").trim();
    const items = Array.isArray(body?.items) ? body.items : [];
    const limit = Math.min(12, Math.max(1, Number(body?.limit || 6)));

    try {
      const djangoRes = await djangoFetch<DjangoShippingQuoteResponse>("/shipping/quote/", {
        method: "POST",
        body: JSON.stringify({
          pincode,
          limit,
          items: items.map((it: any) => ({
            item_id: it.variantId || it.item_id || it.id,
            slug: it.slug,
            quantity: it.quantity || 1,
            weight_grams: it.weightGrams || it.weight_grams || 0,
          })),
        }),
      });

      const feePaise = Math.round(Number(djangoRes.shipping_fee || 0) * 100);
      const nextFeePaise =
        djangoRes.next_bracket_fee !== null && djangoRes.next_bracket_fee !== undefined
          ? Math.round(Number(djangoRes.next_bracket_fee) * 100)
          : null;

      return successResponse({
        zone: djangoRes.zone,
        bracketKey: djangoRes.bracket_key,
        bracketLabel: djangoRes.bracket_label,
        bracketMinGrams: djangoRes.bracket_min_grams,
        bracketMaxGrams: djangoRes.bracket_max_grams,
        currentWeightGrams: djangoRes.current_weight_grams,
        remainingHeadroomGrams: djangoRes.remaining_headroom_grams,
        utilizationPercent: djangoRes.utilization_percent,
        shippingFeePaise: feePaise,
        nextBracketLabel: djangoRes.next_bracket_label,
        nextBracketFeePaise: nextFeePaise,
        potentialExtraFeeSavedPaise: Math.round(
          Number(djangoRes.potential_extra_fee_saved || 0) * 100
        ),
        suggestions: (djangoRes.suggestions || []).map((p) => ({
          id: String(p.id),
          uid: p.uid,
          slug: p.uid || String(p.id),
          title: p.name,
          sellingPricePaise: Math.round(Number(p.selling_price || 0) * 100),
          mrpPaise: Math.round(Number(p.mrp || p.selling_price || 0) * 100),
          weightGrams: Number(p.weight || 0),
          stockCount: p.quantity,
          inStock: Boolean(p.in_stock),
          imageUrl: p.primary_image_url || undefined,
        })),
      });
    } catch {
      // Fallback to local NimbusPost rate table if Django is offline
      const totalWeight = items.reduce(
        (acc: number, it: any) =>
          acc + (Number(it.weightGrams || it.weight_grams || 0) * (Number(it.quantity) || 1)),
        0
      );
      const quote = calculateLocalWeightQuote(totalWeight, pincode);
      return successResponse({
        ...quote,
        suggestions: [],
      });
    }
  } catch (error) {
    return errorResponse("Failed to calculate shipping quote", 500, "SHIPPING_QUOTE_ERROR", error);
  }
}
