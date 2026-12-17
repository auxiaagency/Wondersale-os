"""
Financial analysis & best-selling perfume/bottle-size analytics for Fragman.
Mirrors Wondersale's Accounts & Finance calculations while grouping best-sellers
by Perfume Preset (e.g. IceFresh) with drill-down into Bottle Sizes (50ml, 100ml, 10ml).
"""
from datetime import datetime, timedelta
from decimal import Decimal
from collections import defaultdict
from django.db.models import Sum
from django.utils import timezone

from ..models import (
    FragmanStoreConfig,
    FragmanSaleOrder,
    FragmanSaleOrderItem,
    FragmanCounterPayout,
    FragmanOperatingExpense,
    FragmanProduct,
    FragmanPerfumePreset,
)


def _to_float(val) -> float:
    return round(float(val or 0), 2)


def get_date_window(year=None, month=None, start_date_str=None, end_date_str=None, is_all_time=False):
    now = timezone.localtime()
    if is_all_time:
        return None, None
    if start_date_str and end_date_str:
        try:
            sd = datetime.strptime(start_date_str[:10], '%Y-%m-%d').date()
            ed = datetime.strptime(end_date_str[:10], '%Y-%m-%d').date()
            start_dt = timezone.make_aware(datetime.combine(sd, datetime.min.time()))
            end_dt = timezone.make_aware(datetime.combine(ed, datetime.max.time()))
            return start_dt, end_dt
        except ValueError:
            pass
    y = int(year or now.year)
    m = int(month or now.month)
    start_dt = timezone.make_aware(datetime(y, m, 1, 0, 0, 0))
    if m == 12:
        next_month = timezone.make_aware(datetime(y + 1, 1, 1, 0, 0, 0))
    else:
        next_month = timezone.make_aware(datetime(y, m + 1, 1, 0, 0, 0))
    end_dt = next_month - timedelta(microseconds=1)
    return start_dt, end_dt


def compute_fragman_financial_analysis(year=None, month=None, start_date=None, end_date=None, is_all_time=False):
    cfg = FragmanStoreConfig.get_active_config()
    start_dt, end_dt = get_date_window(year, month, start_date, end_date, is_all_time)

    orders_qs = FragmanSaleOrder.objects.filter(is_superseded=False).exclude(status='cancelled').prefetch_related('items', 'items__product', 'items__preset')
    payouts_qs = FragmanCounterPayout.objects.all()
    expenses_qs = FragmanOperatingExpense.objects.all()

    if start_dt and end_dt:
        orders_qs = orders_qs.filter(created_at__gte=start_dt, created_at__lte=end_dt)
        payouts_qs = payouts_qs.filter(paid_at__gte=start_dt, paid_at__lte=end_dt)
        expenses_qs = expenses_qs.filter(expense_date__gte=start_dt.date(), expense_date__lte=end_dt.date())

    gross_sales = Decimal('0.00')
    returns_amount = Decimal('0.00')
    discounts_total = Decimal('0.00')
    total_tax = Decimal('0.00')
    total_cogs = Decimal('0.00')
    total_units_sold = 0
    total_ml_sold = Decimal('0.00')
    order_count = 0
    due_receivable = Decimal('0.00')

    payment_breakdown = defaultdict(Decimal)
    daily_series = defaultdict(lambda: {'revenue': Decimal('0.00'), 'profit': Decimal('0.00'), 'orders': 0, 'units': 0})

    # Level 1: Perfume Preset grouping (e.g. "IceFresh")
    # Level 2 inside each perfume: Bottle size grouping (e.g. 50ml, 100ml, 10ml)
    perfumes_agg = {}
    bottle_sizes_overall = defaultdict(lambda: {
        'size_ml': Decimal('0.00'),
        'label': '',
        'units_sold': 0,
        'revenue': Decimal('0.00'),
        'cogs': Decimal('0.00'),
        'profit': Decimal('0.00'),
    })

    # Stock lookup by product id for drilldown remaining stock display
    product_stock_map = {
        p.id: p.stock_qty
        for p in FragmanProduct.objects.all()
    }

    for order in orders_qs:
        order_count += 1
        local_dt = timezone.localtime(order.created_at)
        day_key = local_dt.strftime('%Y-%m-%d')

        is_pure_return = (order.status == FragmanSaleOrder.STATUS_REFUNDED and not order.is_exchange)
        order_total = Decimal(order.total_amount or 0)
        order_disc = Decimal(order.discount_amount or 0) + Decimal(order.vip_discount_amount or 0)
        order_tax = Decimal(order.tax_amount or 0)

        if is_pure_return or order_total < 0:
            returns_amount += abs(order_total)
        else:
            gross_sales += order_total
            discounts_total += order_disc
            total_tax += order_tax
            due_receivable += Decimal(order.balance_due or 0)

            pm = order.payment_method or 'cash'
            if pm == 'split':
                payment_breakdown['cash'] += Decimal(order.split_cash_amount or 0)
                payment_breakdown['upi'] += Decimal(order.split_upi_amount or 0)
            else:
                payment_breakdown[pm] += Decimal(order.amount_paid or order_total)

        order_cogs = Decimal('0.00')
        order_net_rev = Decimal('0.00')
        order_units = 0

        for it in order.items.all():
            qty = int(it.quantity or 0)
            line_price = Decimal(it.total_price or 0)
            line_cost = (Decimal(it.unit_cost_price or 0) * Decimal(qty)).quantize(Decimal('0.01'))
            size_ml = Decimal(it.bottle_size_ml_snapshot or 0)

            if it.is_return:
                order_cogs -= line_cost
                order_net_rev -= abs(line_price)
                continue

            order_cogs += line_cost
            order_net_rev += line_price
            order_units += qty
            total_units_sold += qty
            total_ml_sold += (size_ml * Decimal(qty))

            perfume_key = it.preset_id or (it.preset_name_snapshot or it.item_name or 'Other')
            perfume_name = (
                it.preset_name_snapshot
                or (it.preset.name if it.preset else '')
                or it.item_name
                or 'Other'
            )

            if perfume_key not in perfumes_agg:
                perfumes_agg[perfume_key] = {
                    'preset_id': it.preset_id,
                    'perfume_name': perfume_name,
                    'units_sold': 0,
                    'total_ml_sold': Decimal('0.00'),
                    'revenue': Decimal('0.00'),
                    'cogs': Decimal('0.00'),
                    'profit': Decimal('0.00'),
                    'bottle_sizes': {},
                }

            p_bucket = perfumes_agg[perfume_key]
            p_bucket['units_sold'] += qty
            p_bucket['total_ml_sold'] += (size_ml * Decimal(qty))
            p_bucket['revenue'] += line_price
            p_bucket['cogs'] += line_cost
            p_bucket['profit'] += (line_price - line_cost)

            size_key = f"{float(size_ml):g}ml"
            if size_key not in p_bucket['bottle_sizes']:
                p_bucket['bottle_sizes'][size_key] = {
                    'product_id': it.product_id,
                    'product_name': it.item_name,
                    'size_ml': size_ml,
                    'size_label': size_key,
                    'units_sold': 0,
                    'total_ml_sold': Decimal('0.00'),
                    'revenue': Decimal('0.00'),
                    'cogs': Decimal('0.00'),
                    'profit': Decimal('0.00'),
                    'current_stock': product_stock_map.get(it.product_id, 0),
                }

            bs = p_bucket['bottle_sizes'][size_key]
            bs['units_sold'] += qty
            bs['total_ml_sold'] += (size_ml * Decimal(qty))
            bs['revenue'] += line_price
            bs['cogs'] += line_cost
            bs['profit'] += (line_price - line_cost)

            # Overall bottle size stats
            ob = bottle_sizes_overall[size_key]
            ob['size_ml'] = size_ml
            ob['label'] = size_key
            ob['units_sold'] += qty
            ob['revenue'] += line_price
            ob['cogs'] += line_cost
            ob['profit'] += (line_price - line_cost)

        total_cogs += order_cogs
        daily_series[day_key]['revenue'] += order_net_rev
        daily_series[day_key]['profit'] += (order_net_rev - order_cogs)
        daily_series[day_key]['orders'] += 1
        daily_series[day_key]['units'] += order_units

    net_sales = gross_sales - returns_amount
    # Output GST deduction when GST enabled
    if cfg.enable_gst:
        gst_rate = Decimal(cfg.gst_rate or 18)
        gst_base = payment_breakdown.get('upi', Decimal('0.00')) if cfg.gst_calculation_mode == 'upi_only' else net_sales
        estimated_gst = (gst_base * gst_rate / (Decimal('100') + gst_rate)).quantize(Decimal('0.01')) if gst_base > 0 else Decimal('0.00')
    else:
        estimated_gst = Decimal('0.00')

    gross_profit = net_sales - total_cogs
    operating_expenses_total = expenses_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')
    counter_payouts_total = payouts_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')
    net_profit = gross_profit - estimated_gst - operating_expenses_total

    # Operating expense breakdown by category
    expense_by_category = []
    for row in expenses_qs.values('category').annotate(total=Sum('amount')).order_by('-total'):
        expense_by_category.append({
            'category': row['category'],
            'amount': _to_float(row['total']),
        })

    # Format Perfume -> Bottle Size drilldown list sorted by units_sold desc
    perfumes_ranking = []
    for _, pdata in perfumes_agg.items():
        total_p_units = pdata['units_sold'] or 1
        sizes_list = []
        for _, sdata in pdata['bottle_sizes'].items():
            sizes_list.append({
                'product_id': sdata['product_id'],
                'product_name': sdata['product_name'],
                'size_ml': float(sdata['size_ml']),
                'size_label': sdata['size_label'],
                'units_sold': sdata['units_sold'],
                'share_pct': round((sdata['units_sold'] / total_p_units) * 100, 1),
                'total_ml_sold': _to_float(sdata['total_ml_sold']),
                'revenue': _to_float(sdata['revenue']),
                'cogs': _to_float(sdata['cogs']),
                'profit': _to_float(sdata['profit']),
                'current_stock': sdata['current_stock'],
            })
        sizes_list.sort(key=lambda x: (-x['units_sold'], -x['revenue']))

        perfumes_ranking.append({
            'preset_id': pdata['preset_id'],
            'perfume_name': pdata['perfume_name'],
            'units_sold': pdata['units_sold'],
            'total_ml_sold': _to_float(pdata['total_ml_sold']),
            'revenue': _to_float(pdata['revenue']),
            'cogs': _to_float(pdata['cogs']),
            'profit': _to_float(pdata['profit']),
            'top_bottle_size': sizes_list[0]['size_label'] if sizes_list else '-',
            'bottle_sizes': sizes_list,
        })
    perfumes_ranking.sort(key=lambda x: (-x['units_sold'], -x['revenue']))

    overall_sizes_list = sorted(
        [
            {
                'size_label': v['label'],
                'size_ml': float(v['size_ml']),
                'units_sold': v['units_sold'],
                'revenue': _to_float(v['revenue']),
                'cogs': _to_float(v['cogs']),
                'profit': _to_float(v['profit']),
            }
            for v in bottle_sizes_overall.values()
        ],
        key=lambda x: (-x['units_sold'], -x['revenue']),
    )

    chart_series = [
        {
            'date': day,
            'label': day,
            'revenue': _to_float(vals['revenue']),
            'profit': _to_float(vals['profit']),
            'orders': vals['orders'],
            'units': vals['units'],
        }
        for day, vals in sorted(daily_series.items())
    ]

    return {
        'summary': {
            'gross_sales': _to_float(gross_sales),
            'returns_amount': _to_float(returns_amount),
            'net_sales': _to_float(net_sales),
            'discounts_total': _to_float(discounts_total),
            'gst_liability': _to_float(estimated_gst),
            'cogs': _to_float(total_cogs),
            'gross_profit': _to_float(gross_profit),
            'operating_expenses': _to_float(operating_expenses_total),
            'counter_payouts': _to_float(counter_payouts_total),
            'net_profit': _to_float(net_profit),
            'order_count': order_count,
            'total_units_sold': total_units_sold,
            'total_ml_sold': _to_float(total_ml_sold),
            'due_receivable': _to_float(due_receivable),
            'avg_order_value': _to_float(net_sales / order_count) if order_count else 0.0,
            'profit_margin_pct': round((float(net_profit) / float(net_sales)) * 100, 1) if net_sales > 0 else 0.0,
        },
        'payment_breakdown': {k: _to_float(v) for k, v in payment_breakdown.items()},
        'expense_by_category': expense_by_category,
        'chart_series': chart_series,
        'perfumes_ranking': perfumes_ranking,
        'bottle_sizes_overall': overall_sizes_list,
    }


def compute_fragman_product_analytics(product_id=None, preset_id=None, start_date=None, end_date=None, is_all_time=False):
    start_dt, end_dt = get_date_window(start_date_str=start_date, end_date_str=end_date, is_all_time=is_all_time)
    items_qs = (
        FragmanSaleOrderItem.objects
        .select_related('sale_order', 'product', 'preset', 'batch')
        .filter(sale_order__is_superseded=False, is_return=False)
        .exclude(sale_order__status='cancelled')
    )
    if start_dt and end_dt:
        items_qs = items_qs.filter(sale_order__created_at__gte=start_dt, sale_order__created_at__lte=end_dt)
    if product_id:
        items_qs = items_qs.filter(product_id=product_id)
    if preset_id:
        items_qs = items_qs.filter(preset_id=preset_id)

    by_product = {}
    by_batch = {}
    timeline = defaultdict(lambda: {'units': 0, 'revenue': Decimal('0.00'), 'profit': Decimal('0.00')})

    for it in items_qs:
        qty = int(it.quantity or 0)
        rev = Decimal(it.total_price or 0)
        cost = (Decimal(it.unit_cost_price or 0) * Decimal(qty)).quantize(Decimal('0.01'))
        profit = rev - cost
        day = timezone.localtime(it.sale_order.created_at).strftime('%Y-%m-%d')

        timeline[day]['units'] += qty
        timeline[day]['revenue'] += rev
        timeline[day]['profit'] += profit

        pkey = it.product_id or it.item_name
        if pkey not in by_product:
            by_product[pkey] = {
                'product_id': it.product_id,
                'product_name': it.item_name,
                'uid': it.item_uid,
                'preset_name': it.preset_name_snapshot,
                'bottle_size_ml': float(it.bottle_size_ml_snapshot or 0),
                'units_sold': 0,
                'revenue': Decimal('0.00'),
                'cogs': Decimal('0.00'),
                'profit': Decimal('0.00'),
            }
        bp = by_product[pkey]
        bp['units_sold'] += qty
        bp['revenue'] += rev
        bp['cogs'] += cost
        bp['profit'] += profit

        if it.batch_number_snapshot:
            bkey = it.batch_number_snapshot
            if bkey not in by_batch:
                by_batch[bkey] = {
                    'batch_number': bkey,
                    'product_name': it.item_name,
                    'made_at': it.batch_made_at_snapshot.isoformat() if it.batch_made_at_snapshot else None,
                    'units_sold': 0,
                    'revenue': Decimal('0.00'),
                }
            by_batch[bkey]['units_sold'] += qty
            by_batch[bkey]['revenue'] += rev

    products_list = sorted(
        [
            {
                **v,
                'revenue': _to_float(v['revenue']),
                'cogs': _to_float(v['cogs']),
                'profit': _to_float(v['profit']),
            }
            for v in by_product.values()
        ],
        key=lambda x: (-x['units_sold'], -x['revenue']),
    )

    batches_list = sorted(
        [
            {**v, 'revenue': _to_float(v['revenue'])}
            for v in by_batch.values()
        ],
        key=lambda x: -x['units_sold'],
    )

    return {
        'products': products_list,
        'batches': batches_list,
        'timeline': [
            {'date': d, 'units': v['units'], 'revenue': _to_float(v['revenue']), 'profit': _to_float(v['profit'])}
            for d, v in sorted(timeline.items())
        ],
    }
