import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api";
import { djangoFetch, DjangoApiError } from "@/lib/django";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!id) {
      return errorResponse("Order identifier required", 400, "MISSING_ID");
    }

    try {
      const djangoOrder = await djangoFetch<any>(`/orders/track/${encodeURIComponent(id)}/`);
      if (djangoOrder && (djangoOrder.order_number || djangoOrder.id)) {
        const rawItems = Array.isArray(djangoOrder.items) ? djangoOrder.items : [];
        const items = rawItems.map((it: any, idx: number) => {
          const unitPaise = Math.round(Number(it.unit_price || 0) * 100);
          const totalPaise = Math.round(Number(it.total_price || 0) * 100);
          return {
            id: String(it.id || idx),
            productName: it.item_name || "Product",
            variantTitle: it.item_uid || "",
            quantity: Number(it.quantity || 1),
            pricePaise: unitPaise,
            mrpPaise: unitPaise,
            totalPaise,
          };
        });

        const itemTotalPaise = items.reduce((sum: number, it: any) => sum + it.totalPaise, 0);
        const deliveryFeePaise = Math.round(Number(djangoOrder.shipping_fee || 0) * 100);
        const grandTotalPaise = Math.round(Number(djangoOrder.total_amount || 0) * 100);
        const discountPaise = Math.max(0, itemTotalPaise + deliveryFeePaise - grandTotalPaise);

        const rawAddr = djangoOrder.delivery_address || {};
        const address = {
          fullName: rawAddr.fullName || rawAddr.full_name || djangoOrder.customer_name || "Customer",
          mobile: rawAddr.mobile || rawAddr.phone || djangoOrder.customer_mobile || "",
          line1:
            rawAddr.line1 ||
            rawAddr.address_line ||
            rawAddr.address_line1 ||
            rawAddr.street ||
            "Address on file",
          city: rawAddr.city || "",
          state: rawAddr.state || "",
          pincode: rawAddr.pincode || "",
        };

        return successResponse({
          orderNumber: djangoOrder.order_number,
          trackingId: djangoOrder.tracking_id,
          status: djangoOrder.customer_status || djangoOrder.status || "PROCESSING",
          customerStatusLabel: djangoOrder.customer_status_label || "Processing",
          customerStatusMessage:
            djangoOrder.customer_status_message ||
            "Your order is being processed by our store team before dispatch.",
          isApproved: Boolean(djangoOrder.is_approved),
          awbNumber: djangoOrder.awb_number || null,
          courierName: djangoOrder.courier_name || null,
          etd: djangoOrder.etd || null,
          trackingEvents: Array.isArray(djangoOrder.tracking_events)
            ? djangoOrder.tracking_events
            : [],
          paymentMethod: djangoOrder.payment_method || "COD",
          paymentStatus: djangoOrder.payment_status || "PENDING",
          itemTotalPaise,
          deliveryFeePaise,
          discountPaise,
          grandTotalPaise,
          address,
          items,
          createdAt: djangoOrder.created_at,
        });
      }
    } catch (err) {
      if (err instanceof DjangoApiError && err.status === 404) {
        return errorResponse("Order not found with provided tracking identifier.", 404, "ORDER_NOT_FOUND");
      }
      return errorResponse("Unable to fetch order tracking right now.", 503, "TRACKING_UNAVAILABLE");
    }

    return errorResponse("Order not found.", 404, "ORDER_NOT_FOUND");
  } catch (error: any) {
    return errorResponse(error?.message || "Failed to fetch order", 500, "ORDER_FETCH_FAILED");
  }
}
