export type ShippingZone = "A" | "B" | "C" | "D" | "E";

export interface WeightBracket {
  key: string;
  label: string;
  minGrams: number;
  maxGrams: number;
  carrier: string;
  rates: Record<ShippingZone, number>;
}

export const NIMBUSPOST_BRACKETS: WeightBracket[] = [
  {
    key: "250g",
    label: "Up to 250g",
    minGrams: 0,
    maxGrams: 250,
    carrier: "Shree-Maruti 250 gm Surface",
    rates: { A: 28.35, B: 36.75, C: 43.05, D: 49.35, E: 70.35 },
  },
  {
    key: "500g",
    label: "251g - 500g",
    minGrams: 250,
    maxGrams: 500,
    carrier: "Shree-Maruti / Ekart / Xpressbees 500g Surface",
    rates: { A: 29.4, B: 37.8, C: 44.1, D: 50.4, E: 68.15 },
  },
  {
    key: "1kg",
    label: "501g - 1 kg",
    minGrams: 500,
    maxGrams: 1000,
    carrier: "Shadowfax / Ekart 1 kg Surface",
    rates: { A: 61.95, B: 68.25, C: 78.75, D: 88.2, E: 126.0 },
  },
  {
    key: "2kg",
    label: "1 kg - 2 kg",
    minGrams: 1000,
    maxGrams: 2000,
    carrier: "Amazon / Shadowfax 2 kg Surface",
    rates: { A: 81.9, B: 89.25, C: 99.75, D: 109.2, E: 164.85 },
  },
  {
    key: "3kg",
    label: "2 kg - 3 kg",
    minGrams: 2000,
    maxGrams: 3000,
    carrier: "Shadowfax / Ekart 3 kg Surface",
    rates: { A: 103.95, B: 110.25, C: 120.75, D: 130.2, E: 185.85 },
  },
  {
    key: "5kg",
    label: "3 kg - 5 kg",
    minGrams: 3000,
    maxGrams: 5000,
    carrier: "Xpressbees / Ekart 5 kg Surface",
    rates: { A: 152.25, B: 182.7, C: 194.25, D: 204.75, E: 262.54 },
  },
  {
    key: "10kg",
    label: "5 kg - 10 kg",
    minGrams: 5000,
    maxGrams: 10000,
    carrier: "Xpressbees / Delhivery 10 kg Surface",
    rates: { A: 199.5, B: 247.8, C: 332.85, D: 393.75, E: 451.5 },
  },
  {
    key: "20kg",
    label: "10 kg - 20 kg",
    minGrams: 10000,
    maxGrams: 20000,
    carrier: "Delhivery 20 kg Surface",
    rates: { A: 525.0, B: 651.0, C: 749.7, D: 871.5, E: 1050.0 },
  },
];

const METRO_PREFIXES = ["110", "400", "560", "600", "700", "500", "411", "380"];
const SPECIAL_PREFIXES = ["18", "19", "78", "79", "744", "682"];
const REGIONAL_PREFIXES = ["45", "46", "47", "48"];

export function resolveShippingZone(pincode: string): ShippingZone {
  const clean = (pincode || "").replace(/\D/g, "");
  if (clean.length !== 6) return "D";
  if (clean.startsWith("462")) return "A";
  if (REGIONAL_PREFIXES.some((p) => clean.startsWith(p))) return "B";
  if (METRO_PREFIXES.some((p) => clean.startsWith(p))) return "C";
  if (SPECIAL_PREFIXES.some((p) => clean.startsWith(p))) return "E";
  return "D";
}

export interface WeightShippingQuote {
  zone: ShippingZone;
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
}

export function calculateLocalWeightQuote(
  totalWeightGrams: number,
  pincode: string = "462001"
): WeightShippingQuote {
  const zone = resolveShippingZone(pincode);
  const rawWeight = Math.max(0, Number(totalWeightGrams) || 0);

  if (rawWeight <= 0) {
    return {
      zone,
      bracketKey: "none",
      bracketLabel: "Empty Parcel",
      bracketMinGrams: 0,
      bracketMaxGrams: 0,
      currentWeightGrams: 0,
      remainingHeadroomGrams: 0,
      utilizationPercent: 0,
      shippingFeePaise: 0,
      nextBracketLabel: null,
      nextBracketFeePaise: null,
      potentialExtraFeeSavedPaise: 0,
    };
  }

  let activeIdx = NIMBUSPOST_BRACKETS.length - 1;
  for (let i = 0; i < NIMBUSPOST_BRACKETS.length; i++) {
    if (rawWeight <= NIMBUSPOST_BRACKETS[i].maxGrams) {
      activeIdx = i;
      break;
    }
  }

  const active = NIMBUSPOST_BRACKETS[activeIdx];
  let minG = active.minGrams;
  let maxG = active.maxGrams;
  let feeInr = active.rates[zone];
  let remaining = Math.max(0, Number((maxG - rawWeight).toFixed(2)));
  let nextLabel: string | null = null;
  let nextFeeInr: number | null = null;

  if (rawWeight <= maxG) {
    const next = NIMBUSPOST_BRACKETS[activeIdx + 1];
    if (next) {
      nextLabel = next.label;
      nextFeeInr = next.rates[zone];
    }
  } else {
    const parcels = Math.ceil(rawWeight / 20000);
    const base20 = active.rates[zone];
    feeInr = Number((parcels * base20).toFixed(2));
    maxG = parcels * 20000;
    minG = (parcels - 1) * 20000;
    remaining = Math.max(0, Number((maxG - rawWeight).toFixed(2)));
    nextLabel = `${parcels * 20} kg+`;
    nextFeeInr = Number(((parcels + 1) * base20).toFixed(2));
  }

  const span = Math.max(1, maxG - minG);
  const utilization = Math.min(100, Math.max(0, Math.round(((rawWeight - minG) / span) * 100)));
  const feePaise = Math.round(feeInr * 100);
  const nextFeePaise = nextFeeInr !== null ? Math.round(nextFeeInr * 100) : null;

  return {
    zone,
    bracketKey: active.key,
    bracketLabel: active.label,
    bracketMinGrams: minG,
    bracketMaxGrams: maxG,
    currentWeightGrams: Number(rawWeight.toFixed(2)),
    remainingHeadroomGrams: remaining,
    utilizationPercent: utilization,
    shippingFeePaise: feePaise,
    nextBracketLabel: nextLabel,
    nextBracketFeePaise: nextFeePaise,
    potentialExtraFeeSavedPaise:
      nextFeePaise !== null ? Math.max(0, nextFeePaise - feePaise) : 0,
  };
}
