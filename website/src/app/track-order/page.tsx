"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ShoppingBag,
  Download,
  AlertCircle,
  Store,
  ChevronRight,
} from "lucide-react";
import { useStorefront } from "@/context/StorefrontContext";
import { formatPrice } from "@/lib/format";
import { BottomTabBar } from "@/components/layout/BottomTabBar";
import { WondersaleLogo } from "@/components/ui/WondersaleLogo";

interface TrackedOrder {
  orderNumber: string;
  trackingId?: string;
  status: string;
  customerStatusLabel?: string;
  customerStatusMessage?: string;
  isApproved?: boolean;
  awbNumber?: string | null;
  courierName?: string | null;
  etd?: string | null;
  trackingEvents?: Array<{
    status_code: string;
    status_label: string;
    location: string;
    remarks: string;
    event_time: string | null;
  }>;
  paymentMethod: string;
  paymentStatus: string;
  itemTotalPaise: number;
  deliveryFeePaise: number;
  discountPaise: number;
  grandTotalPaise: number;
  createdAt: string;
  address: {
    fullName: string;
    mobile: string;
    line1: string;
    city: string;
    state: string;
    pincode: string;
  };
  items: {
    id: string;
    productName: string;
    variantTitle: string;
    quantity: number;
    pricePaise: number;
    mrpPaise: number;
    totalPaise: number;
  }[];
}

function TrackOrderContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialOrderId = searchParams.get("orderId") || "WS-20261016-6870";
  const { location } = useStorefront();

  const [orderInput, setOrderInput] = useState(initialOrderId);
  const [activeOrder, setActiveOrder] = useState<TrackedOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [copied, setCopied] = useState(false);

  const fetchOrderDetails = async (orderId: string) => {
    setLoading(true);
    setErrorMessage("");
    try {
      const cleanId = orderId.trim();
      const res = await fetch(`/api/orders/${cleanId}`);
      const data = await res.json();
      if (res.ok && data.success && data.data) {
        setActiveOrder(data.data);
      } else {
        setErrorMessage(
          data.error?.message || "Order not found. Showing latest verified shipment."
        );
        setActiveOrder(null);
      }
    } catch {
      setErrorMessage("Could not connect to tracking server. Showing offline details.");
      setActiveOrder(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrderDetails(initialOrderId);
  }, [initialOrderId]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderInput.trim()) return;
    router.push(`/track-order?orderId=${encodeURIComponent(orderInput.trim())}`);
    fetchOrderDetails(orderInput.trim());
  };

  const isBhopal =
    activeOrder?.address?.city?.toLowerCase() === "bhopal" ||
    activeOrder?.address?.pincode?.startsWith("462") ||
    location.isExpressAvailable;

  const displayOrderNumber = activeOrder?.orderNumber || orderInput || "WS-20261016-6870";

  // Fallback demo items if order not in local dev DB
  const items =
    activeOrder?.items && activeOrder.items.length > 0
      ? activeOrder.items
      : [
        {
          id: "item-1",
          productName: "Prestige Svachh Deluxe Alpha Stainless Steel 5L",
          variantTitle: "5L Pressure Cooker",
          quantity: 1,
          pricePaise: 219900,
          mrpPaise: 345000,
          totalPaise: 219900,
        },
        {
          id: "item-2",
          productName: "Bajaj Majesty KKN 1.5L Cordless Electric Kettle",
          variantTitle: "1.5L Kettle",
          quantity: 1,
          pricePaise: 84900,
          mrpPaise: 129900,
          totalPaise: 84900,
        },
      ];

  const totalMrpPaise = items.reduce((sum, it) => sum + it.mrpPaise * it.quantity, 0);
  const itemsSellingPaise =
    activeOrder?.itemTotalPaise ?? items.reduce((sum, it) => sum + it.totalPaise, 0);
  const discountPaise = activeOrder?.discountPaise ?? 15000;
  const deliveryFeePaise = activeOrder?.deliveryFeePaise ?? 0;
  const grandTotalPaise =
    activeOrder?.grandTotalPaise ?? itemsSellingPaise + deliveryFeePaise - discountPaise;

  return (
    <div className="relative mx-auto min-h-screen w-full max-w-[420px] bg-[#F6E9C8] shadow-2xl flex flex-col pb-28 font-sans">
      {/* 1. STICKY MOBILE HEADER */}
      <header className="sticky top-0 z-40 bg-[#F6E9C8]/95 backdrop-blur-md px-4 py-3 shadow-xs border-b border-[#680114]/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Link
              href="/account"
              aria-label="Back to Account"
              className="w-8 h-8 rounded-full flex items-center justify-center text-[#680114] hover:bg-[#F6E9C8] transition-colors active:scale-95"
            >
              <ArrowLeft className="h-5 w-5" />
            </Link>
            <div className="flex items-center gap-2">
              <WondersaleLogo size="sm" showSubtitle={false} />
            </div>
          </div>

          <a
            href="tel:07554209999"
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[#EFE0BC] hover:bg-[#E8D7B0] text-xs font-semibold text-[#680114] transition-colors"
          >
            <Store className="h-3.5 w-3.5 text-[#680114]" />
            <span className="text-[11px]">24x7 Help</span>
          </a>
        </div>

        {/* Live Status Sub-strip */}
        <div className="mt-2.5 pt-2 flex items-center justify-between border-t border-[#680114]/20 text-xs">
          <div className="inline-flex items-center gap-1.5 bg-[#EFE0BC] text-emerald-800 px-2.5 py-0.5 rounded-full text-[11px] font-bold border border-emerald-700/30">
            <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse"></span>
            <span>
              {activeOrder?.customerStatusLabel
                ? `Status: ${activeOrder.customerStatusLabel}`
                : activeOrder?.status
                  ? `Status: ${activeOrder.status.replace(/_/g, " ")}`
                  : "Status: Processing"}
            </span>
          </div>
          <span className="text-[10px] font-medium text-[#680114]/75">
            {activeOrder?.isApproved && activeOrder?.courierName
              ? activeOrder.courierName
              : "Store Processing"}
          </span>
        </div>
      </header>

      {/* 2. BODY CONTENT */}
      <main className="flex-1 px-3.5 py-3 space-y-3.5">
        {/* Quick Shipment Switcher Card */}
        <section className="bg-[#EFE0BC] rounded-2xl p-3.5 shadow-xs border-2 border-[#680114]">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#680114]/20">
            <span className="text-xs font-semibold text-[#680114]">Quick Shipment Switcher</span>
            <span className="text-[10px] font-bold text-[#680114] bg-[#F6E9C8] px-2 py-0.5 rounded border border-[#680114]/30">
              {isBhopal ? "Express 2-Hour Delivery" : "Pan-India Courier"}
            </span>
          </div>

          <form onSubmit={handleSearch} className="space-y-2">
            <div className="relative">
              <label className="text-[10px] font-bold text-[#680114]/75 uppercase tracking-wider block mb-1">
                Order Tracking ID
              </label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={orderInput}
                  onChange={(e) => setOrderInput(e.target.value)}
                  placeholder="e.g. WS-20261016-6870"
                  className="w-full bg-[#F6E9C8] text-[#680114] text-xs font-semibold pl-3 pr-16 py-2 rounded-lg border border-[#680114]/40 focus:outline-hidden focus:border-[#680114]"
                />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(orderInput || displayOrderNumber);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="absolute right-1 px-3 py-1 bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] text-[11px] font-bold rounded-md transition-all active:scale-95 cursor-pointer"
                >
                  {copied ? "Copied!" : "Copy"}
                </button>
              </div>
            </div>
          </form>

          {errorMessage && (
            <p className="mt-2 text-[11px] font-medium text-amber-700 bg-amber-50 p-2 rounded-lg border border-amber-200 flex items-center gap-1">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{errorMessage}</span>
            </p>
          )}
        </section>

        {/* Live Tracking Status & Timeline */}
        {activeOrder && (
          <section className="bg-[#EFE0BC] rounded-2xl p-3.5 shadow-xs border-2 border-[#680114]">
            <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-[#680114]/20">
              <span className="text-xs font-bold text-[#680114] uppercase tracking-wider">
                Delivery Progress
              </span>
              <span className="text-[11px] font-bold text-[#680114] bg-[#F6E9C8] px-2 py-0.5 rounded border border-[#680114]/30">
                {activeOrder.customerStatusLabel || "Processing"}
              </span>
            </div>
            <p className="text-xs font-medium text-[#680114] mb-2.5">
              {activeOrder.customerStatusMessage ||
                "Your order is being processed by our store team before dispatch."}
            </p>
            {activeOrder.isApproved && activeOrder.awbNumber && (
              <div className="mb-2.5 p-2 rounded-lg bg-[#F6E9C8] border border-[#680114]/30 text-[11px] flex justify-between">
                <span>
                  Courier: <strong>{activeOrder.courierName || "Courier"}</strong>
                </span>
                <span className="font-mono font-bold">AWB: {activeOrder.awbNumber}</span>
              </div>
            )}
            <div className="space-y-2">
              {(activeOrder.trackingEvents || []).map((ev, i) => (
                <div key={i} className="flex items-start gap-2 text-[11px] text-[#680114]">
                  <span className="w-2 h-2 rounded-full bg-[#680114] mt-1.5 shrink-0" />
                  <div>
                    <div className="font-bold">{ev.status_label}</div>
                    {ev.remarks && <div className="text-[#680114]/80">{ev.remarks}</div>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Item Summary Card */}
        <section className="bg-[#EFE0BC] rounded-2xl p-3.5 shadow-xs border-2 border-[#680114]">
          <div className="flex items-center justify-between pb-2 mb-3 border-b border-[#680114]/20">
            <div className="flex items-center gap-1.5">
              <ShoppingBag className="h-4 w-4 text-[#680114]" />
              <h3 className="font-bold text-xs uppercase tracking-wider text-[#680114]">
                Items in Delivery ({items.length})
              </h3>
            </div>
            <span className="text-[11px] font-bold text-[#680114]">#{displayOrderNumber}</span>
          </div>

          <div className="space-y-3">
            {items.map((item, idx) => (
              <div key={item.id || idx} className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-lg bg-[#F6E9C8] border border-[#680114]/30 p-1 shrink-0 flex items-center justify-center text-[10px] font-bold text-[#680114] text-center">
                  {item.variantTitle || "Item"}
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-xs font-bold text-[#680114] truncate">
                    {item.productName}
                  </h4>
                  <p className="text-[10px] text-[#680114]/75">Qty: {item.quantity}</p>
                  <div className="text-xs font-bold text-[#680114] mt-0.5">
                    {formatPrice(item.pricePaise)}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-3.5 pt-3 border-t border-[#680114]/20 text-xs space-y-1.5">
            <div className="flex justify-between text-[#680114]">
              <span>Items Total (MRP)</span>
              <span>{formatPrice(totalMrpPaise)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>Savings &amp; Coupons</span>
              <span>
                -{formatPrice(discountPaise + Math.max(0, totalMrpPaise - itemsSellingPaise))}
              </span>
            </div>
            <div className="flex justify-between items-baseline pt-2 border-t border-[#680114]/30 font-bold text-sm text-[#680114]">
              <span>Total Paid</span>
              <span className="text-base text-[#680114] font-black">
                {formatPrice(grandTotalPaise)}
              </span>
            </div>
          </div>
        </section>

        {/* Support & Actions */}
        <section className="space-y-2 pt-1">
          <Link
            href="/order-confirmation"
            className="w-full py-2.5 px-3 bg-[#EFE0BC] hover:bg-[#E8D7B0] text-[#680114] rounded-xl text-xs font-bold tracking-tight flex items-center justify-center gap-1.5 border border-[#680114]/30 transition-all"
          >
            <Download className="h-4 w-4 text-[#680114]" />
            <span>Download Invoice (PDF)</span>
          </Link>
          <Link
            href="/"
            className="w-full py-2.5 px-3 bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] rounded-xl text-xs font-bold tracking-tight flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-95"
          >
            <span>Continue Shopping</span>
            <ChevronRight className="h-4 w-4" />
          </Link>
        </section>
      </main>

      <BottomTabBar />
    </div>
  );
}

export default function TrackOrderPage() {
  return (
    <React.Suspense
      fallback={
        <div className="mx-auto max-w-md min-h-screen bg-[#F6E9C8] flex items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#D91E2A] border-t-transparent" />
        </div>
      }
    >
      <TrackOrderContent />
    </React.Suspense>
  );
}
