import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api";
import { djangoFetch, DjangoApiError } from "@/lib/django";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      customerName,
      customerMobile,
      shippingAddress,
      items,
      paymentMethod,
      paymentId,
      couponCode,
      notes,
    } = body;

    const mobile = customerMobile || shippingAddress?.mobile || "";
    const name = customerName || shippingAddress?.fullName || "Valued Customer";
    const authHeader = request.headers.get("authorization");

    const djangoPayload = {
      customer_name: name,
      mobile,
      delivery_address: shippingAddress || {},
      payment_method: paymentMethod?.startsWith("RAZORPAY") ? "ONLINE" : "COD",
      payment_id: paymentId || "",
      notes: notes || (couponCode ? `Coupon applied: ${couponCode}` : ""),
      items: (items || []).map((item: any) => ({
        item_id: item.variantId || item.id,
        slug: item.slug,
        quantity: item.quantity || 1,
      })),
    };

    const djangoHeaders: Record<string, string> = {};
    if (authHeader) {
      djangoHeaders["Authorization"] = authHeader;
    }

    try {
      const djangoRes = await djangoFetch<any>("/orders/", {
        method: "POST",
        headers: djangoHeaders,
        body: JSON.stringify(djangoPayload),
      });

      if (djangoRes && djangoRes.order) {
        const ord = djangoRes.order;
        return successResponse({
          orderNumber: ord.order_number,
          trackingId: djangoRes.tracking_id || ord.tracking_id,
          totalAmount: ord.total_amount,
          status: ord.customer_status || ord.status || "PROCESSING",
          customerStatusLabel: ord.customer_status_label || "Processing",
          customerStatusMessage:
            ord.customer_status_message ||
            "Your order has been received and is currently processing at our store.",
          customerName: name,
          customerMobile: mobile,
          shippingAddress,
          items,
        });
      }
    } catch (djangoErr) {
      if (djangoErr instanceof DjangoApiError && djangoErr.status >= 400 && djangoErr.status < 500) {
        return errorResponse(djangoErr.message, djangoErr.status, "ORDER_VALIDATION_FAILED", djangoErr.data);
      }
      console.warn("Django order sync unavailable:", djangoErr);
      return errorResponse(
        "Order service temporarily unavailable. Please try again shortly.",
        503,
        "ORDER_SERVICE_UNAVAILABLE"
      );
    }

    return errorResponse("Failed to create order", 502, "ORDER_CREATION_FAILED");
  } catch (error) {
    return errorResponse("Failed to process order", 500, "ORDER_CREATION_FAILED", error);
  }
}
