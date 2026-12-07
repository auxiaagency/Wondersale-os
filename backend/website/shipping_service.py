import os
from datetime import timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

from django.utils import timezone

# NimbusPost Essential Plan Forward Surface Rate Table (Inclusive of GST, INR)
# Brackets ordered ascending by max_grams.
NIMBUSPOST_BRACKETS: List[Dict[str, Any]] = [
    {
        'key': '250g',
        'label': 'Up to 250g',
        'min_grams': 0,
        'max_grams': 250,
        'carrier': 'Shree-Maruti 250 gm Surface',
        'rates': {'A': Decimal('28.35'), 'B': Decimal('36.75'), 'C': Decimal('43.05'), 'D': Decimal('49.35'), 'E': Decimal('70.35')},
    },
    {
        'key': '500g',
        'label': '251g - 500g',
        'min_grams': 250,
        'max_grams': 500,
        'carrier': 'Shree-Maruti / Ekart / Xpressbees 500g Surface',
        'rates': {'A': Decimal('29.40'), 'B': Decimal('37.80'), 'C': Decimal('44.10'), 'D': Decimal('50.40'), 'E': Decimal('68.15')},
    },
    {
        'key': '1kg',
        'label': '501g - 1 kg',
        'min_grams': 500,
        'max_grams': 1000,
        'carrier': 'Shadowfax / Ekart 1 kg Surface',
        'rates': {'A': Decimal('61.95'), 'B': Decimal('68.25'), 'C': Decimal('78.75'), 'D': Decimal('88.20'), 'E': Decimal('126.00')},
    },
    {
        'key': '2kg',
        'label': '1 kg - 2 kg',
        'min_grams': 1000,
        'max_grams': 2000,
        'carrier': 'Amazon / Shadowfax 2 kg Surface',
        'rates': {'A': Decimal('81.90'), 'B': Decimal('89.25'), 'C': Decimal('99.75'), 'D': Decimal('109.20'), 'E': Decimal('164.85')},
    },
    {
        'key': '3kg',
        'label': '2 kg - 3 kg',
        'min_grams': 2000,
        'max_grams': 3000,
        'carrier': 'Shadowfax / Ekart 3 kg Surface',
        'rates': {'A': Decimal('103.95'), 'B': Decimal('110.25'), 'C': Decimal('120.75'), 'D': Decimal('130.20'), 'E': Decimal('185.85')},
    },
    {
        'key': '5kg',
        'label': '3 kg - 5 kg',
        'min_grams': 3000,
        'max_grams': 5000,
        'carrier': 'Xpressbees / Ekart 5 kg Surface',
        'rates': {'A': Decimal('152.25'), 'B': Decimal('182.70'), 'C': Decimal('194.25'), 'D': Decimal('204.75'), 'E': Decimal('262.54')},
    },
    {
        'key': '10kg',
        'label': '5 kg - 10 kg',
        'min_grams': 5000,
        'max_grams': 10000,
        'carrier': 'Xpressbees / Delhivery 10 kg Surface',
        'rates': {'A': Decimal('199.50'), 'B': Decimal('247.80'), 'C': Decimal('332.85'), 'D': Decimal('393.75'), 'E': Decimal('451.50')},
    },
    {
        'key': '20kg',
        'label': '10 kg - 20 kg',
        'min_grams': 10000,
        'max_grams': 20000,
        'carrier': 'Delhivery 20 kg Surface',
        'rates': {'A': Decimal('525.00'), 'B': Decimal('651.00'), 'C': Decimal('749.70'), 'D': Decimal('871.50'), 'E': Decimal('1050.00')},
    },
]

METRO_PREFIXES = ('110', '400', '560', '600', '700', '500', '411', '380')
SPECIAL_ZONE_PREFIXES = ('18', '19', '78', '79', '744', '682')
REGIONAL_MP_PREFIXES = ('45', '46', '47', '48')


def resolve_shipping_zone(pincode: str) -> str:
    """
    Maps a 6-digit Indian destination pincode to a NimbusPost zone (A-E)
    relative to Wondersale's origin hub in Bhopal (462xxx).
    """
    clean_pin = ''.join(filter(str.isdigit, str(pincode or '')))
    if len(clean_pin) != 6:
        return 'D'
    if clean_pin.startswith('462'):
        return 'A'
    if clean_pin.startswith(REGIONAL_MP_PREFIXES):
        return 'B'
    if clean_pin.startswith(METRO_PREFIXES):
        return 'C'
    if clean_pin.startswith(SPECIAL_ZONE_PREFIXES):
        return 'E'
    return 'D'


def calculate_weight_bracket(
    total_weight_grams: float,
    pincode: str = '462001',
    packaging_tare_grams: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Determines the active NimbusPost weight bracket, shipping fee, remaining headroom
    before entering the next bracket, and next-bracket pricing for comparison.
    """
    zone = resolve_shipping_zone(pincode)
    tare = (
        packaging_tare_grams
        if packaging_tare_grams is not None
        else int(os.getenv('SHIPPING_PACKAGING_TARE_GRAMS', 0))
    )

    raw_weight = max(0.0, float(total_weight_grams or 0))
    if raw_weight <= 0:
        return {
            'zone': zone,
            'bracket_key': 'none',
            'bracket_label': 'Empty Parcel',
            'bracket_min_grams': 0,
            'bracket_max_grams': 0,
            'current_weight_grams': 0.0,
            'chargeable_weight_grams': 0.0,
            'packaging_tare_grams': tare,
            'remaining_headroom_grams': 0.0,
            'utilization_percent': 0,
            'shipping_fee': 0.0,
            'next_bracket_label': None,
            'next_bracket_fee': None,
            'potential_extra_fee_saved': 0.0,
            'carrier_reference': None,
        }

    chargeable = round(raw_weight + max(0, tare), 2)

    active_idx = len(NIMBUSPOST_BRACKETS) - 1
    for idx, bracket in enumerate(NIMBUSPOST_BRACKETS):
        if chargeable <= bracket['max_grams']:
            active_idx = idx
            break

    active = NIMBUSPOST_BRACKETS[active_idx]
    max_g = active['max_grams']
    min_g = active['min_grams']

    if chargeable <= max_g:
        fee = float(active['rates'][zone])
        remaining = round(max(0.0, max_g - chargeable), 2)
        next_bracket = NIMBUSPOST_BRACKETS[active_idx + 1] if active_idx + 1 < len(NIMBUSPOST_BRACKETS) else None
        next_fee = float(next_bracket['rates'][zone]) if next_bracket else None
        next_label = next_bracket['label'] if next_bracket else None
        extra_saved = round(next_fee - fee, 2) if next_fee is not None else 0.0
    else:
        # Over 20kg: scale in 20kg parcels using the 20kg slab rate
        parcels = int(-(-chargeable // 20000))  # ceiling division
        base_20kg_fee = float(active['rates'][zone])
        fee = round(parcels * base_20kg_fee, 2)
        slab_ceiling = parcels * 20000
        remaining = round(max(0.0, slab_ceiling - chargeable), 2)
        max_g = slab_ceiling
        min_g = (parcels - 1) * 20000
        next_label = f"{parcels * 20} kg+"
        next_fee = round((parcels + 1) * base_20kg_fee, 2)
        extra_saved = round(base_20kg_fee, 2)

    span = max(1, max_g - min_g)
    utilization = min(100, max(0, round(((chargeable - min_g) / span) * 100)))

    return {
        'zone': zone,
        'bracket_key': active['key'],
        'bracket_label': active['label'],
        'bracket_min_grams': min_g,
        'bracket_max_grams': max_g,
        'current_weight_grams': round(raw_weight, 2),
        'chargeable_weight_grams': chargeable,
        'packaging_tare_grams': tare,
        'remaining_headroom_grams': remaining,
        'utilization_percent': utilization,
        'shipping_fee': fee,
        'next_bracket_label': next_label,
        'next_bracket_fee': next_fee,
        'potential_extra_fee_saved': max(0.0, extra_saved),
        'carrier_reference': active['carrier'],
    }


def get_best_selling_items_within_weight(
    max_weight_grams: float,
    exclude_item_ids: Optional[List[int]] = None,
    limit: int = 6,
):
    """
    Returns top-selling, in-stock, website-listed Item objects whose weight
    fits within max_weight_grams (> 0 and <= max_weight_grams).
    """
    if max_weight_grams <= 0 or limit <= 0:
        return []

    from inventory.models import Item
    from inventory.dashboard_services import get_dashboard_analytics

    exclude_set = set(int(x) for x in (exclude_item_ids or []) if x)
    max_wt_dec = Decimal(str(round(float(max_weight_grams), 2)))

    eligible_qs = (
        Item.objects.filter(
            is_listed_on_website=True,
            quantity__gt=0,
            weight__isnull=False,
            weight__gt=Decimal('0.00'),
            weight__lte=max_wt_dec,
            images__isnull=False,
        )
        .prefetch_related('images', 'subcategories', 'subcategories__category')
        .select_related('store')
        .distinct()
    )
    if exclude_set:
        eligible_qs = eligible_qs.exclude(id__in=exclude_set)

    eligible_map = {item.id: item for item in eligible_qs}
    if not eligible_map:
        return []

    now = timezone.now()
    start_30d = (now - timedelta(days=30)).strftime('%Y-%m-%d')
    end_today = now.strftime('%Y-%m-%d')

    ordered_items = []
    seen_ids = set()

    try:
        analytics = get_dashboard_analytics(start_date=start_30d, end_date=end_today)
        best_selling = analytics.get('best_selling_products', [])
        for record in best_selling:
            item_id = record.get('item_id')
            if item_id and item_id in eligible_map and item_id not in seen_ids:
                ordered_items.append(eligible_map[item_id])
                seen_ids.add(item_id)
                if len(ordered_items) >= limit:
                    return ordered_items
    except Exception:
        # Gracefully fall back to highest-stock / newest items if analytics unavailable
        pass

    for item in eligible_qs.order_by('-quantity', '-created_at'):
        if item.id not in seen_ids:
            ordered_items.append(item)
            seen_ids.add(item.id)
            if len(ordered_items) >= limit:
                break

    return ordered_items
