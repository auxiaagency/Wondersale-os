"use client";

import React from "react";
import Link from "next/link";
import { Scale, PackageCheck, Plus, Flame, Truck } from "lucide-react";
import { formatPrice } from "@/lib/format";

export interface WeightSuggestionItem {
  id: string;
  uid?: string;
  slug: string;
  title: string;
  sellingPricePaise: number;
  mrpPaise: number;
  weightGrams: number;
  stockCount?: number;
  inStock?: boolean;
  imageUrl?: string;
}

export interface WeightBracketQuote {
  zone: string;
  bracketKey: string;
  bracketLabel: string;
  bracketMinGrams: number;
  bracketMaxGrams: number;
  currentWeightGrams: number;
  remainingHeadroomGrams: number;
  utilizationPercent: number;
  shippingFeePaise: number;
  nextBracketLabel: string | null;
  nextBracketFeePaise: number | null;
  potentialExtraFeeSavedPaise: number;
  suggestions: WeightSuggestionItem[];
}

interface WeightBracketUpsellProps {
  quote: WeightBracketQuote | null;
  loading: boolean;
  onAddSuggestion: (item: WeightSuggestionItem) => void;
}

function formatWeight(grams: number): string {
  if (grams >= 1000) {
    const kg = grams / 1000;
    return `${Number.isInteger(kg) ? kg : kg.toFixed(2).replace(/\.?0+$/, "")} kg`;
  }
  return `${Math.round(grams)}g`;
}

export function WeightBracketUpsell({
  quote,
  loading,
  onAddSuggestion,
}: WeightBracketUpsellProps) {
  if (!quote || quote.currentWeightGrams <= 0) return null;

  const hasHeadroom = quote.remainingHeadroomGrams > 0;
  const hasSuggestions = quote.suggestions && quote.suggestions.length > 0;

  return (
    <section
      aria-label="Shipping Weight Bracket Optimizer"
      className="bg-[#EFE0BC] border-2 border-[#680114]/25 rounded-2xl md:rounded-3xl p-4 sm:p-5 shadow-xs space-y-4"
    >
      {/* Top Weight Meter & Delivery Bracket Info */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#680114] text-[#F6E9C8] flex items-center justify-center shrink-0">
              <Scale className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-serif font-extrabold text-[#680114] leading-tight">
                Shipping Weight Bracket: {quote.bracketLabel}
              </h2>
              <p className="text-[11px] sm:text-xs text-[#680114]/80 font-medium">
                Parcel weight:{" "}
                <strong className="text-[#680114]">
                  {formatWeight(quote.currentWeightGrams)}
                </strong>{" "}
                / {formatWeight(quote.bracketMaxGrams)} • Zone {quote.zone} delivery:{" "}
                <strong className="text-[#680114]">
                  {formatPrice(quote.shippingFeePaise)}
                </strong>
              </p>
            </div>
          </div>

          {hasHeadroom ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#EAF7EE] border border-[#1E824C] text-[#1E824C] text-[11px] font-bold">
              <Truck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {formatWeight(quote.remainingHeadroomGrams)} free space left!
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F6E9C8] border border-[#680114]/30 text-[#680114] text-[11px] font-bold">
              <PackageCheck className="w-3.5 h-3.5 shrink-0" />
              <span>Bracket optimally packed!</span>
            </span>
          )}
        </div>

        {/* Visual Progress Bar */}
        <div className="w-full h-2.5 bg-[#E2CFA2] rounded-full overflow-hidden border border-[#680114]/15">
          <div
            className="h-full bg-gradient-to-r from-[#680114] to-[#1E824C] rounded-full transition-all duration-300"
            style={{ width: `${Math.min(100, Math.max(6, quote.utilizationPercent))}%` }}
          />
        </div>

        {hasHeadroom && (
          <p className="text-xs text-[#680114]/90 font-medium leading-relaxed">
            Add up to{" "}
            <strong className="text-[#1E824C]">
              {formatWeight(quote.remainingHeadroomGrams)}
            </strong>{" "}
            more to your cart and pay the{" "}
            <strong className="text-[#680114]">exact same delivery charge</strong>
            {quote.potentialExtraFeeSavedPaise > 0 && quote.nextBracketLabel ? (
              <>
                {" "}
                (avoiding {quote.nextBracketLabel} slab{" "}
                <strong className="text-[#680114]">
                  +{formatPrice(quote.potentialExtraFeeSavedPaise)}
                </strong>
                ).
              </>
            ) : (
              "."
            )}
          </p>
        )}
      </div>

      {/* Best-Selling Products That Fit Within Remaining Weight */}
      {hasHeadroom && (
        <div className="pt-3 border-t border-[#680114]/15 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Flame className="w-4 h-4 text-[#88091E] shrink-0" />
              <h3 className="text-xs sm:text-sm font-serif font-bold text-[#680114]">
                Most Selling Items ≤ {formatWeight(quote.remainingHeadroomGrams)} (₹0 Extra Delivery)
              </h3>
            </div>
            {loading && (
              <span className="text-[11px] text-[#680114]/70 font-medium">Updating...</span>
            )}
          </div>

          {hasSuggestions ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
              {quote.suggestions.map((item) => (
                <div
                  key={item.id}
                  className="bg-[#F6E9C8] border border-[#DBC599] rounded-2xl p-2.5 flex sm:flex-col items-center sm:items-stretch gap-3 sm:gap-2 shadow-2xs hover:border-[#680114] transition-all"
                >
                  <Link
                    href={`/product/${item.slug}`}
                    className="w-16 h-16 sm:w-full sm:h-28 rounded-xl bg-[#EFE0BC] border border-[#DBC599] overflow-hidden flex items-center justify-center p-1.5 shrink-0"
                  >
                    {item.imageUrl ? (
                      <img
                        src={item.imageUrl}
                        alt={item.title}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <PackageCheck className="w-6 h-6 text-[#680114]/40" />
                    )}
                  </Link>

                  <div className="flex-1 min-w-0 flex flex-col justify-between gap-1.5">
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EAF7EE] border border-[#1E824C]/40 text-[#1E824C] text-[10px] font-bold">
                          {formatWeight(item.weightGrams)} • ₹0 extra ship
                        </span>
                      </div>
                      <Link
                        href={`/product/${item.slug}`}
                        className="text-xs font-serif font-bold text-[#680114] line-clamp-2 hover:underline"
                      >
                        {item.title}
                      </Link>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-sm font-extrabold text-[#680114]">
                          {formatPrice(item.sellingPricePaise)}
                        </span>
                        {item.mrpPaise > item.sellingPricePaise && (
                          <span className="text-[10px] line-through text-[#680114]/60">
                            {formatPrice(item.mrpPaise)}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onAddSuggestion(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#680114] hover:bg-[#88091E] text-[#F6E9C8] text-[11px] font-serif font-bold transition-all active:scale-95 cursor-pointer shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : !loading ? (
            <p className="text-xs text-[#680114]/75 italic">
              No in-stock best sellers currently weigh ≤ {formatWeight(quote.remainingHeadroomGrams)}. Your parcel is nearly at the top of its bracket!
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
