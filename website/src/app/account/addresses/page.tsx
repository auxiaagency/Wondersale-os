"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Home,
  Briefcase,
  MapPin,
  Plus,
  Check,
  Trash2,
} from "lucide-react";
import { GlobalHeader } from "@/components/layout/GlobalHeader";
import { StorefrontFooter } from "@/components/layout/StorefrontFooter";
import { BottomTabBar } from "@/components/layout/BottomTabBar";
import { useStorefront } from "@/context/StorefrontContext";

interface SavedAddressItem {
  id: string;
  label: "Home" | "Work" | "Other";
  fullName: string;
  mobile: string;
  line1: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  isDefault?: boolean;
}

const STORAGE_KEY = "wondersale_saved_addresses";

export default function SavedAddressesPage() {
  const { location, setLocation } = useStorefront();
  const [addresses, setAddresses] = useState<SavedAddressItem[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [toast, setToast] = useState("");

  // New address form state
  const [label, setLabel] = useState<"Home" | "Work" | "Other">("Home");
  const [fullName, setFullName] = useState("");
  const [mobile, setMobile] = useState("");
  const [line1, setLine1] = useState("");
  const [locality, setLocality] = useState("");
  const [city, setCity] = useState("Bhopal");
  const [stateName, setStateName] = useState("Madhya Pradesh");
  const [pincode, setPincode] = useState("");
  const [formError, setFormError] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setAddresses(parsed);
          return;
        }
      }
    } catch {
      // ignore parse errors
    }

    const initial: SavedAddressItem[] = [
      {
        id: "addr-1",
        label: "Home",
        fullName: "Default Address",
        mobile: "9755004996",
        line1: "Plot 14, Zone II",
        locality: location.locality || "MP Nagar",
        city: location.city || "Bhopal",
        state: location.state || "Madhya Pradesh",
        pincode: location.pincode || "462001",
        isDefault: true,
      },
    ];
    setAddresses(initial);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
  }, [location.city, location.locality, location.pincode, location.state]);

  const showToastMsg = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 2500);
  };

  const persistAddresses = (next: SavedAddressItem[]) => {
    setAddresses(next);
    if (typeof window !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  };

  const handleSelectDefault = (addr: SavedAddressItem) => {
    const next = addresses.map((item) => ({
      ...item,
      isDefault: item.id === addr.id,
    }));
    persistAddresses(next);
    setLocation({
      pincode: addr.pincode,
      city: addr.city,
      state: addr.state,
      locality: addr.locality,
      isExpressAvailable: addr.pincode.startsWith("462"),
      isDeliverable: true,
    });
    showToastMsg(`Default address set to ${addr.locality} (${addr.pincode})`);
  };

  const handleDelete = (id: string) => {
    const target = addresses.find((a) => a.id === id);
    const next = addresses.filter((a) => a.id !== id);
    if (target?.isDefault && next.length > 0) {
      next[0].isDefault = true;
      setLocation({
        pincode: next[0].pincode,
        city: next[0].city,
        state: next[0].state,
        locality: next[0].locality,
        isExpressAvailable: next[0].pincode.startsWith("462"),
        isDeliverable: true,
      });
    }
    persistAddresses(next);
    showToastMsg("Address removed");
  };

  const handleSaveNew = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    const cleanPin = pincode.replace(/\D/g, "");
    if (!fullName.trim() || !line1.trim() || !locality.trim() || !city.trim()) {
      setFormError("Please fill in all required address fields.");
      return;
    }
    if (!/^\d{6}$/.test(cleanPin)) {
      setFormError("Please enter a valid 6-digit pincode.");
      return;
    }

    const newAddr: SavedAddressItem = {
      id: `addr-${Date.now()}`,
      label,
      fullName: fullName.trim(),
      mobile: mobile.trim() || "9755004996",
      line1: line1.trim(),
      locality: locality.trim(),
      city: city.trim(),
      state: stateName.trim() || "Madhya Pradesh",
      pincode: cleanPin,
      isDefault: true,
    };

    const next = [
      ...addresses.map((a) => ({ ...a, isDefault: false })),
      newAddr,
    ];
    persistAddresses(next);
    setLocation({
      pincode: newAddr.pincode,
      city: newAddr.city,
      state: newAddr.state,
      locality: newAddr.locality,
      isExpressAvailable: newAddr.pincode.startsWith("462"),
      isDeliverable: true,
    });

    setFullName("");
    setMobile("");
    setLine1("");
    setLocality("");
    setPincode("");
    setShowAddForm(false);
    showToastMsg("New address saved & set as default");
  };

  return (
    <div className="min-h-screen bg-[#F6E9C8] text-[#680114] font-sans flex flex-col">
      <GlobalHeader />

      <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-6 pb-28 space-y-5">
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href="/account"
              className="w-9 h-9 rounded-full bg-[#EFE0BC] border-2 border-[#680114] flex items-center justify-center text-[#680114] hover:bg-[#E8D7B0] transition-colors"
              aria-label="Back to Account"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <h1 className="text-xl sm:text-2xl font-serif font-extrabold text-[#680114] leading-tight">
                Saved Addresses
              </h1>
              <p className="text-xs text-[#680114]/80 font-medium">
                Choose your default delivery address or add a new one
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] text-xs font-serif font-bold shadow-xs active:scale-95 transition-all cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>{showAddForm ? "Cancel" : "Add New"}</span>
          </button>
        </div>

        {/* Add New Address Form */}
        {showAddForm && (
          <section className="bg-[#EFE0BC] rounded-2xl border-2 border-[#680114] p-4 sm:p-5 shadow-xs">
            <h2 className="text-sm font-serif font-extrabold text-[#680114] mb-3">
              Save a New Address
            </h2>
            <form onSubmit={handleSaveNew} className="space-y-3">
              <div className="flex items-center gap-2">
                {(["Home", "Work", "Other"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setLabel(type)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-serif font-bold border transition-all cursor-pointer ${
                      label === type
                        ? "bg-[#680114] text-[#F6E9C8] border-[#680114]"
                        : "bg-[#F6E9C8] text-[#680114] border-[#680114]/40 hover:border-[#680114]"
                    }`}
                  >
                    {type}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Full Name *"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
                <input
                  type="tel"
                  placeholder="Mobile Number"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
              </div>

              <input
                type="text"
                placeholder="House / Flat No., Building *"
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Area / Locality (e.g. MP Nagar) *"
                  value={locality}
                  onChange={(e) => setLocality(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
                <input
                  type="text"
                  placeholder="6-Digit Pincode *"
                  maxLength={6}
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="City *"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
                <input
                  type="text"
                  placeholder="State"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6E9C8] border border-[#680114]/40 text-xs font-medium text-[#680114] focus:outline-hidden focus:border-[#680114]"
                />
              </div>

              {formError && (
                <p className="text-xs font-semibold text-red-700 bg-red-100 px-3 py-2 rounded-lg border border-red-300">
                  {formError}
                </p>
              )}

              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-xl bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] text-xs font-serif font-bold shadow-xs active:scale-95 transition-all cursor-pointer"
              >
                Save &amp; Use This Address
              </button>
            </form>
          </section>
        )}

        {/* Existing Saved Addresses List */}
        <section className="space-y-3">
          {addresses.map((addr) => {
            const Icon =
              addr.label === "Work"
                ? Briefcase
                : addr.label === "Home"
                ? Home
                : MapPin;
            return (
              <div
                key={addr.id}
                className={`rounded-2xl p-4 border-2 transition-all ${
                  addr.isDefault
                    ? "bg-[#EFE0BC] border-[#680114] shadow-xs"
                    : "bg-[#EFE0BC]/70 border-[#680114]/40 hover:border-[#680114]"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[#680114] text-[#F6E9C8] flex items-center justify-center shrink-0 mt-0.5">
                      <Icon className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-serif font-extrabold text-[#680114]">
                          {addr.label}
                        </span>
                        {addr.isDefault && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#680114] text-[#F6E9C8] text-[10px] font-serif font-bold">
                            <Check className="h-3 w-3" /> Default
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-bold text-[#680114] mt-1">
                        {addr.fullName} {addr.mobile ? `• ${addr.mobile}` : ""}
                      </p>
                      <p className="text-xs text-[#680114]/85 font-medium mt-0.5">
                        {addr.line1}, {addr.locality}, {addr.city}, {addr.state} -{" "}
                        <strong>{addr.pincode}</strong>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!addr.isDefault && (
                      <button
                        type="button"
                        onClick={() => handleSelectDefault(addr)}
                        className="px-3 py-1.5 rounded-lg bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] text-[11px] font-serif font-bold transition-all active:scale-95 cursor-pointer"
                      >
                        Use Address
                      </button>
                    )}
                    {addresses.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDelete(addr.id)}
                        className="p-1.5 rounded-lg bg-[#F6E9C8] hover:bg-red-100 text-[#680114] border border-[#680114]/30 transition-colors cursor-pointer"
                        aria-label="Delete address"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      </main>

      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 bg-[#680114] text-[#F6E9C8] px-4 py-2.5 rounded-xl border-2 border-[#EFE0BC] shadow-lg flex items-center gap-2 text-xs font-serif font-bold">
          <Check className="h-4 w-4 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}

      <div className="hidden md:block">
        <StorefrontFooter />
      </div>
      <BottomTabBar />
    </div>
  );
}
