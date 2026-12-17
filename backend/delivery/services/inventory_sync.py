from django.db import transaction

from inventory.models import Item, StockMovement
from inventory.services import adjust_stock
from website.models import WebsiteOrder


def _ensure_ledger_baseline(item: Item, staff_member=None):
    """
    If an item was seeded directly with `quantity > 0` without any StockMovement rows,
    materialize its opening ledger balance so `adjust_stock` preserves accurate totals.
    """
    if not StockMovement.objects.filter(item=item).exists() and (item.quantity or 0) > 0:
        adjust_stock(
            item=item,
            change=int(item.quantity),
            reason=StockMovement.REASON_INITIAL_IMPORT,
            note="Opening stock balance materialized before online order deduction",
            performed_by=staff_member,
            user_display="Website Fulfillment",
        )


def deduct_order_stock(order: WebsiteOrder, staff_member=None) -> bool:
    """
    Atomically deducts inventory quantities for every linked WebsiteOrderItem
    via the immutable StockMovement ledger. Idempotent via `order.stock_deducted`.
    """
    with transaction.atomic():
        locked_order = WebsiteOrder.objects.select_for_update().get(pk=order.pk)
        if locked_order.stock_deducted and not locked_order.stock_restored:
            return False

        order_items = list(locked_order.items.select_related('item').order_by('id'))
        for oi in order_items:
            if not oi.item_id:
                continue
            locked_item = Item.objects.select_for_update().get(pk=oi.item_id)
            _ensure_ledger_baseline(locked_item, staff_member=staff_member)
            adjust_stock(
                item=locked_item,
                change=-int(oi.quantity),
                reason=StockMovement.REASON_ONLINE_SALE,
                note=f"Online Order #{locked_order.order_number} (Tracking: {locked_order.tracking_id})",
                performed_by=staff_member,
                user_display="Website Fulfillment" if staff_member is None else "",
            )

        locked_order.stock_deducted = True
        locked_order.stock_restored = False
        locked_order.save(update_fields=['stock_deducted', 'stock_restored', 'updated_at'])
        order.stock_deducted = True
        order.stock_restored = False
        return True


def restore_order_stock(order: WebsiteOrder, staff_member=None, reason_note: str = "") -> bool:
    """
    Atomically restores inventory quantities for a cancelled/rejected/RTO order
    if stock was previously deducted and not yet restored.
    """
    with transaction.atomic():
        locked_order = WebsiteOrder.objects.select_for_update().get(pk=order.pk)
        if not locked_order.stock_deducted or locked_order.stock_restored:
            return False

        order_items = list(locked_order.items.select_related('item').order_by('id'))
        note_suffix = f" ({reason_note})" if reason_note else ""
        for oi in order_items:
            if not oi.item_id:
                continue
            locked_item = Item.objects.select_for_update().get(pk=oi.item_id)
            adjust_stock(
                item=locked_item,
                change=int(oi.quantity),
                reason=StockMovement.REASON_ONLINE_RETURN,
                note=f"Online Order #{locked_order.order_number} restored{note_suffix}",
                performed_by=staff_member,
                user_display="Website Fulfillment" if staff_member is None else "",
            )

        locked_order.stock_restored = True
        locked_order.save(update_fields=['stock_restored', 'updated_at'])
        order.stock_restored = True
        return True
