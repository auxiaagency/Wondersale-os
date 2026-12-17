import hashlib
import hmac
import logging
from decimal import Decimal
from typing import Any, Dict, Optional

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from delivery.models import (
    DeliveryAuditLog,
    DeliveryShipment,
    DeliveryTrackingEvent,
    PickupWarehouse,
)
from inventory.models import GlobalSequence
from website.models import WebsiteOrder

from .inventory_sync import deduct_order_stock, restore_order_stock
from .nimbuspost_client import (
    DeliveryProviderError,
    get_delivery_provider,
    load_delivery_settings,
)

logger = logging.getLogger(__name__)

# Mapping of NimbusPost webhook / tracking statuses -> internal DeliveryShipment status & WebsiteOrder status
NIMBUS_STATUS_MAP = {
    'booked': (DeliveryShipment.STATUS_BOOKED, 'CONFIRMED', 'Shipment Booked'),
    'manifested': (DeliveryShipment.STATUS_MANIFESTED, 'CONFIRMED', 'Manifest Generated'),
    'pickup scheduled': (DeliveryShipment.STATUS_PICKUP_SCHEDULED, 'CONFIRMED', 'Pickup Scheduled'),
    'picked up': (DeliveryShipment.STATUS_PICKED_UP, 'SHIPPED', 'Picked Up by Courier'),
    'in transit': (DeliveryShipment.STATUS_IN_TRANSIT, 'SHIPPED', 'In Transit'),
    'out for delivery': (DeliveryShipment.STATUS_OUT_FOR_DELIVERY, 'SHIPPED', 'Out for Delivery'),
    'delivered': (DeliveryShipment.STATUS_DELIVERED, 'DELIVERED', 'Delivered'),
    'ndr': (DeliveryShipment.STATUS_NDR, 'SHIPPED', 'Delivery Attempted (NDR)'),
    'undelivered': (DeliveryShipment.STATUS_NDR, 'SHIPPED', 'Delivery Attempted (NDR)'),
    'rto initiated': (DeliveryShipment.STATUS_RTO_INITIATED, 'SHIPPED', 'RTO Initiated'),
    'rto in transit': (DeliveryShipment.STATUS_RTO_INITIATED, 'SHIPPED', 'RTO In Transit'),
    'rto delivered': (DeliveryShipment.STATUS_RTO_DELIVERED, 'CANCELLED', 'RTO Delivered to Store'),
    'cancelled': (DeliveryShipment.STATUS_CANCELLED, 'CANCELLED', 'Shipment Cancelled'),
}


def _extract_consignee(order: WebsiteOrder) -> Dict[str, str]:
    addr = order.delivery_address if isinstance(order.delivery_address, dict) else {}
    name = (
        addr.get('fullName')
        or addr.get('full_name')
        or addr.get('name')
        or getattr(order.customer, 'name', '')
        or 'Customer'
    )
    phone = (
        addr.get('mobile')
        or addr.get('phone')
        or getattr(order.customer, 'mobile', '')
        or ''
    )
    alt_phone = addr.get('alternatePhone') or addr.get('alternate_phone') or ''
    line1 = (
        addr.get('line1')
        or addr.get('address_line1')
        or addr.get('address_line')
        or addr.get('address')
        or addr.get('street')
        or ''
    )
    if not line1 and (addr.get('houseFlatNo') or addr.get('streetArea')):
        parts = [addr.get('houseFlatNo', ''), addr.get('streetArea', '')]
        line1 = ', '.join(p for p in parts if p)
    line2 = addr.get('line2') or addr.get('address_line2') or addr.get('landmark') or ''
    if addr.get('landmark') and 'near' not in str(line2).lower():
        line2 = f"Near {addr.get('landmark')}" if line2 == addr.get('landmark') else line2

    city = addr.get('city') or 'Bhopal'
    state = addr.get('state') or 'Madhya Pradesh'
    pincode = ''.join(filter(str.isdigit, str(addr.get('pincode') or '462001')))[:6] or '462001'
    email = addr.get('email') or getattr(order.customer, 'email', '') or ''

    return {
        'name': str(name).strip()[:120],
        'phone': ''.join(filter(str.isdigit, str(phone)))[-10:] or str(phone).strip()[:15],
        'alt_phone': ''.join(filter(str.isdigit, str(alt_phone)))[-10:] if alt_phone else '',
        'address': str(line1 or 'Address on file').strip()[:250],
        'address_2': str(line2).strip()[:150],
        'city': str(city).strip()[:100],
        'state': str(state).strip()[:100],
        'pincode': pincode,
        'email': str(email).strip()[:120],
    }


def compute_order_parcel_defaults(order: WebsiteOrder, warehouse: PickupWarehouse) -> Dict[str, Decimal]:
    items = list(order.items.select_related('item').all())
    total_item_weight = Decimal('0.00')
    max_len = Decimal('0.00')
    max_brd = Decimal('0.00')
    total_hgt = Decimal('0.00')

    for oi in items:
        qty = max(1, int(oi.quantity or 1))
        it = oi.item
        if it is not None:
            if it.weight and it.weight > Decimal('0.00'):
                total_item_weight += Decimal(it.weight) * qty
            if it.length and it.length > max_len:
                max_len = Decimal(it.length)
            if it.width and it.width > max_brd:
                max_brd = Decimal(it.width)
            if it.height and it.height > Decimal('0.00'):
                total_hgt += Decimal(it.height) * qty

    if total_item_weight <= Decimal('0.00') and order.total_weight_grams and order.total_weight_grams > Decimal('0.00'):
        total_item_weight = Decimal(order.total_weight_grams)

    if total_item_weight <= Decimal('0.00'):
        total_item_weight = Decimal('450.00')

    tare = Decimal(str(warehouse.default_tare_grams or 0))
    final_weight = (total_item_weight + tare).quantize(Decimal('0.01'))

    return {
        'weight_grams': max(Decimal('50.00'), final_weight),
        'length_cm': max_len if max_len > Decimal('0.00') else warehouse.default_length_cm,
        'breadth_cm': max_brd if max_brd > Decimal('0.00') else warehouse.default_breadth_cm,
        'height_cm': total_hgt if total_hgt > Decimal('0.00') else warehouse.default_height_cm,
    }


def initialize_shipment_for_order(order: WebsiteOrder) -> DeliveryShipment:
    """
    Creates the pending DeliveryShipment for a newly placed WebsiteOrder.
    Strictly DOES NOT book with NimbusPost — waits for explicit employee approval.
    """
    existing = DeliveryShipment.objects.filter(website_order=order).first()
    if existing:
        return existing

    warehouse = PickupWarehouse.get_default_hub(order.store)
    if order.store_id is None and warehouse.store_id:
        order.store = warehouse.store
        order.save(update_fields=['store', 'updated_at'])

    dims = compute_order_parcel_defaults(order, warehouse)
    pay_method = (order.payment_method or 'COD').upper()
    is_prepaid = pay_method in ('ONLINE', 'UPI', 'CARD', 'RAZORPAY', 'RAZORPAY_UPI', 'PREPAID') or order.payment_status == 'PAID'
    payment_type = DeliveryShipment.PAYMENT_PREPAID if is_prepaid else DeliveryShipment.PAYMENT_COD
    cod_amount = Decimal('0.00') if is_prepaid else Decimal(order.total_amount or '0.00')

    cfg = load_delivery_settings()
    shipment = DeliveryShipment.objects.create(
        website_order=order,
        warehouse=warehouse,
        approval_status=DeliveryShipment.APPROVAL_PENDING,
        delivery_status=DeliveryShipment.STATUS_AWAITING_APPROVAL,
        provider_mode=cfg['provider_mode'],
        package_weight_grams=dims['weight_grams'],
        package_length_cm=dims['length_cm'],
        package_breadth_cm=dims['breadth_cm'],
        package_height_cm=dims['height_cm'],
        payment_type=payment_type,
        declared_value=Decimal(order.total_amount or '0.00'),
        cod_amount=cod_amount,
        customer_shipping_fee=Decimal(order.shipping_fee or '0.00'),
    )

    DeliveryTrackingEvent.objects.create(
        shipment=shipment,
        source=DeliveryTrackingEvent.SOURCE_SYSTEM,
        status_code='PROCESSING',
        status_label='Order Received — Processing',
        location=warehouse.pickup_city,
        remarks='Awaiting employee verification and dispatch approval.',
    )
    DeliveryAuditLog.record(
        shipment=shipment,
        action='created',
        actor=None,
        notes=f"Shipment queued for employee approval (Order #{order.order_number}).",
        metadata={
            'weight_grams': float(dims['weight_grams']),
            'payment_type': payment_type,
            'declared_value': float(order.total_amount or 0),
        },
    )
    return shipment


def check_shipment_courier_rates(
    shipment_id: int,
    overrides: Optional[Dict[str, Any]] = None,
    staff_member=None,
    ip_address: str = "",
) -> Dict[str, Any]:
    shipment = DeliveryShipment.objects.select_related('website_order', 'warehouse').get(pk=shipment_id)
    overrides = overrides or {}

    weight_g = float(overrides.get('package_weight_grams') or shipment.package_weight_grams or 500)
    length_cm = float(overrides.get('package_length_cm') or shipment.package_length_cm or 20)
    breadth_cm = float(overrides.get('package_breadth_cm') or shipment.package_breadth_cm or 15)
    height_cm = float(overrides.get('package_height_cm') or shipment.package_height_cm or 10)

    consignee = _extract_consignee(shipment.website_order)
    provider = get_delivery_provider()
    couriers = provider.check_serviceability(
        origin_pincode=shipment.warehouse.pickup_pincode or '462001',
        destination_pincode=consignee['pincode'],
        payment_type=shipment.payment_type,
        weight_grams=weight_g,
        length_cm=length_cm,
        breadth_cm=breadth_cm,
        height_cm=height_cm,
        order_amount=float(shipment.declared_value or 0),
    )

    DeliveryAuditLog.record(
        shipment=shipment,
        action='rates_checked',
        actor=staff_member,
        ip_address=ip_address,
        notes=f"Checked {provider.mode} serviceability for pincode {consignee['pincode']} ({weight_g}g).",
        metadata={'courier_count': len(couriers), 'weight_grams': weight_g},
    )

    return {
        'provider_mode': provider.mode,
        'origin_pincode': shipment.warehouse.pickup_pincode,
        'destination_pincode': consignee['pincode'],
        'payment_type': shipment.payment_type,
        'weight_grams': weight_g,
        'dimensions_cm': {'length': length_cm, 'breadth': breadth_cm, 'height': height_cm},
        'couriers': couriers,
    }


def _build_nimbuspost_booking_payload(shipment: DeliveryShipment) -> Dict[str, Any]:
    order = shipment.website_order
    wh = shipment.warehouse
    consignee = _extract_consignee(order)
    order_items = []
    subtotal = Decimal('0.00')

    for oi in order.items.select_related('item', 'item__hsn_code').all():
        subtotal += Decimal(oi.total_price or '0.00')
        hsn_code = ''
        if oi.item and oi.item.hsn_code:
            hsn_code = oi.item.hsn_code.code
        order_items.append({
            'name': oi.item_name[:120],
            'sku': oi.item_uid or f"ITEM-{oi.id}",
            'units': int(oi.quantity or 1),
            'selling_price': float(oi.unit_price),
            'discount': 0,
            'hsn': hsn_code,
        })

    payload: Dict[str, Any] = {
        'order_number': order.order_number,
        'shipping_charges': float(shipment.customer_shipping_fee or 0),
        'discount': 0,
        'cod_charges': 0,
        'payment_type': 'cod' if shipment.payment_type == DeliveryShipment.PAYMENT_COD else 'prepaid',
        'order_amount': float(shipment.declared_value or subtotal),
        'package_weight': int(round(float(shipment.package_weight_grams))),
        'package_length': round(float(shipment.package_length_cm), 2),
        'package_breadth': round(float(shipment.package_breadth_cm), 2),
        'package_height': round(float(shipment.package_height_cm), 2),
        'consignee': {
            'name': consignee['name'],
            'address': consignee['address'],
            'address_2': consignee['address_2'],
            'city': consignee['city'],
            'state': consignee['state'],
            'pincode': consignee['pincode'],
            'phone': consignee['phone'],
            'email': consignee['email'],
        },
        'pickup': {
            'warehouse_name': wh.nimbus_warehouse_name,
            'name': wh.contact_name or wh.store.name,
            'address': wh.pickup_address or wh.store.address,
            'city': wh.pickup_city or wh.store.city or 'Bhopal',
            'state': wh.pickup_state or wh.store.state or 'Madhya Pradesh',
            'pincode': wh.pickup_pincode or wh.store.pincode or '462001',
            'phone': wh.contact_phone or wh.store.phone or '9755004996',
        },
        'order_items': order_items,
    }
    if shipment.courier_id:
        payload['courier_id'] = shipment.courier_id
    return payload


def _execute_provider_booking(shipment_id: int, staff_member, auto_manifest: bool = False, ip_address: str = "") -> DeliveryShipment:
    shipment = DeliveryShipment.objects.select_related(
        'website_order',
        'website_order__customer',
        'warehouse',
        'warehouse__store',
    ).get(pk=shipment_id)

    provider = get_delivery_provider()
    payload = _build_nimbuspost_booking_payload(shipment)

    try:
        booking_res = provider.create_shipment(payload)
        awb = str(booking_res.get('awb_number') or '').strip()
        if not awb:
            raise DeliveryProviderError(
                "Courier booking succeeded without returning an AWB number.",
                code='MISSING_AWB',
                status_code=502,
                payload=booking_res,
            )

        manifest_url = str(booking_res.get('manifest_url') or '')
        final_delivery_status = DeliveryShipment.STATUS_BOOKED
        if auto_manifest:
            try:
                man_res = provider.generate_manifest([awb])
                if man_res.get('manifest_url'):
                    manifest_url = man_res['manifest_url']
                final_delivery_status = DeliveryShipment.STATUS_MANIFESTED
            except DeliveryProviderError as man_err:
                logger.warning(f"Shipment {awb} booked but auto-manifest failed: {man_err.message}")

        with transaction.atomic():
            locked = DeliveryShipment.objects.select_for_update().select_related('website_order').get(pk=shipment_id)
            locked.provider_mode = provider.mode
            locked.nimbus_order_id = str(booking_res.get('nimbus_order_id') or '')
            locked.nimbus_shipment_id = str(booking_res.get('nimbus_shipment_id') or '')
            locked.awb_number = awb
            if booking_res.get('courier_id'):
                locked.courier_id = str(booking_res['courier_id'])
            if booking_res.get('courier_name'):
                locked.courier_name = str(booking_res['courier_name'])
            locked.routing_code = str(booking_res.get('routing_code') or '')
            locked.label_url = str(booking_res.get('label_url') or '')
            locked.manifest_url = manifest_url
            locked.etd = str(booking_res.get('etd') or '')
            if booking_res.get('freight_charge') is not None:
                try:
                    locked.courier_freight_cost = Decimal(str(booking_res['freight_charge'])).quantize(Decimal('0.01'))
                except Exception:
                    pass
            locked.delivery_status = final_delivery_status
            locked.last_error = ''
            locked.raw_booking_response = booking_res.get('raw') or {}
            locked.save()

            order = locked.website_order
            order.status = 'CONFIRMED'
            order.save(update_fields=['status', 'updated_at'])

            DeliveryTrackingEvent.objects.create(
                shipment=locked,
                source=DeliveryTrackingEvent.SOURCE_EMPLOYEE,
                status_code=final_delivery_status,
                status_label='Approved & Booked for Dispatch',
                location=locked.warehouse.pickup_city,
                remarks=f"Approved by {staff_member.name} ({staff_member.staff_id}). AWB: {awb} ({locked.courier_name or 'Courier'}).",
            )
            DeliveryAuditLog.record(
                shipment=locked,
                action='booking_succeeded',
                actor=staff_member,
                ip_address=ip_address,
                notes=f"Shipment booked via {provider.mode}. AWB: {awb}",
                metadata={
                    'awb_number': awb,
                    'courier_id': locked.courier_id,
                    'courier_name': locked.courier_name,
                    'receipt_number': locked.receipt_number,
                    'provider_mode': provider.mode,
                },
            )
        return DeliveryShipment.objects.select_related('website_order', 'warehouse', 'warehouse__store').get(pk=shipment_id)

    except DeliveryProviderError as exc:
        with transaction.atomic():
            locked = DeliveryShipment.objects.select_for_update().get(pk=shipment_id)
            locked.provider_mode = provider.mode
            locked.delivery_status = DeliveryShipment.STATUS_BOOKING_FAILED
            locked.last_error = exc.message[:1000]
            locked.raw_booking_response = exc.payload or {'error': exc.message}
            locked.save(update_fields=['provider_mode', 'delivery_status', 'last_error', 'raw_booking_response', 'updated_at'])

            DeliveryAuditLog.record(
                shipment=locked,
                action='booking_failed',
                actor=staff_member,
                ip_address=ip_address,
                notes=f"Provider booking failed: {exc.message}",
                metadata={'code': exc.code, 'provider_mode': provider.mode},
            )
        raise


def approve_and_book_shipment(
    shipment_id: int,
    staff_member,
    overrides: Optional[Dict[str, Any]] = None,
    ip_address: str = "",
) -> DeliveryShipment:
    """
    Strictly enforces employee approval prior to booking with NimbusPost.
    1. Acquires row lock on DeliveryShipment & WebsiteOrder.
    2. Validates state, prepaid status, and atomically deducts inventory stock if not yet deducted.
    3. Records employee approval & transitions to BOOKING_IN_PROGRESS.
    4. Releases DB write lock before executing external NimbusPost HTTP call.
    """
    if staff_member is None:
        raise ValidationError("Authenticated employee record is required to approve deliveries.")

    overrides = overrides or {}
    auto_manifest = bool(overrides.get('auto_manifest', False))

    with transaction.atomic():
        shipment = (
            DeliveryShipment.objects
            .select_for_update()
            .select_related('website_order', 'warehouse')
            .get(pk=shipment_id)
        )
        order = WebsiteOrder.objects.select_for_update().get(pk=shipment.website_order_id)

        if shipment.is_booked_with_courier:
            raise ValidationError(
                f"Order #{order.order_number} is already approved and booked (AWB: {shipment.awb_number})."
            )
        if shipment.delivery_status == DeliveryShipment.STATUS_BOOKING_IN_PROGRESS:
            raise ValidationError("Booking is already in progress for this order. Please wait.")
        if shipment.approval_status == DeliveryShipment.APPROVAL_REJECTED or order.status == 'CANCELLED':
            raise ValidationError("Cannot approve a rejected or cancelled order.")

        if shipment.payment_type == DeliveryShipment.PAYMENT_PREPAID and order.payment_status == 'FAILED':
            raise ValidationError("Cannot approve an order whose online payment failed.")

        # Apply optional employee-verified overrides before booking
        if overrides.get('warehouse_id'):
            wh = PickupWarehouse.objects.get(pk=int(overrides['warehouse_id']))
            shipment.warehouse = wh
        if overrides.get('package_weight_grams') is not None:
            wt = Decimal(str(overrides['package_weight_grams'])).quantize(Decimal('0.01'))
            if wt <= Decimal('0.00'):
                raise ValidationError("Package weight must be greater than 0 grams.")
            shipment.package_weight_grams = wt
        if overrides.get('package_length_cm') is not None:
            shipment.package_length_cm = max(Decimal('1.00'), Decimal(str(overrides['package_length_cm'])).quantize(Decimal('0.01')))
        if overrides.get('package_breadth_cm') is not None:
            shipment.package_breadth_cm = max(Decimal('1.00'), Decimal(str(overrides['package_breadth_cm'])).quantize(Decimal('0.01')))
        if overrides.get('package_height_cm') is not None:
            shipment.package_height_cm = max(Decimal('1.00'), Decimal(str(overrides['package_height_cm'])).quantize(Decimal('0.01')))
        if overrides.get('courier_id') is not None:
            shipment.courier_id = str(overrides['courier_id']).strip()
        if overrides.get('courier_name') is not None:
            shipment.courier_name = str(overrides['courier_name']).strip()
        if overrides.get('service_type') is not None:
            shipment.service_type = str(overrides['service_type']).strip()

        # Idempotent inventory stock deduction via StockMovement ledger
        deduct_order_stock(order, staff_member=staff_member)

        if not shipment.receipt_number:
            seq_val = GlobalSequence.get_next_val('delivery_receipt')
            shipment.receipt_number = f"DLV-{seq_val:06d}"

        shipment.approval_status = DeliveryShipment.APPROVAL_APPROVED
        shipment.approved_by = staff_member
        shipment.approved_by_name = getattr(staff_member, 'name', '') or str(staff_member)
        shipment.approved_by_staff_id = getattr(staff_member, 'staff_id', '') or ''
        shipment.approved_at = timezone.now()
        shipment.delivery_status = DeliveryShipment.STATUS_BOOKING_IN_PROGRESS
        shipment.last_error = ''
        shipment.save()

        DeliveryAuditLog.record(
            shipment=shipment,
            action='approved',
            actor=staff_member,
            ip_address=ip_address,
            notes=f"Employee {shipment.approved_by_name} approved order #{order.order_number} for courier booking.",
            metadata={
                'receipt_number': shipment.receipt_number,
                'weight_grams': float(shipment.package_weight_grams),
                'dimensions_cm': [
                    float(shipment.package_length_cm),
                    float(shipment.package_breadth_cm),
                    float(shipment.package_height_cm),
                ],
                'courier_id': shipment.courier_id,
            },
        )

    return _execute_provider_booking(shipment_id, staff_member, auto_manifest=auto_manifest, ip_address=ip_address)


def retry_failed_booking(
    shipment_id: int,
    staff_member,
    overrides: Optional[Dict[str, Any]] = None,
    ip_address: str = "",
) -> DeliveryShipment:
    overrides = overrides or {}
    auto_manifest = bool(overrides.get('auto_manifest', False))

    with transaction.atomic():
        shipment = DeliveryShipment.objects.select_for_update().select_related('website_order').get(pk=shipment_id)
        if shipment.approval_status != DeliveryShipment.APPROVAL_APPROVED:
            raise ValidationError("Order must be approved before retrying booking.")
        if shipment.delivery_status != DeliveryShipment.STATUS_BOOKING_FAILED:
            raise ValidationError(f"Booking retry is only valid when status is BOOKING_FAILED (current: {shipment.delivery_status}).")

        if overrides.get('package_weight_grams') is not None:
            shipment.package_weight_grams = max(Decimal('1.00'), Decimal(str(overrides['package_weight_grams'])).quantize(Decimal('0.01')))
        if overrides.get('package_length_cm') is not None:
            shipment.package_length_cm = max(Decimal('1.00'), Decimal(str(overrides['package_length_cm'])).quantize(Decimal('0.01')))
        if overrides.get('package_breadth_cm') is not None:
            shipment.package_breadth_cm = max(Decimal('1.00'), Decimal(str(overrides['package_breadth_cm'])).quantize(Decimal('0.01')))
        if overrides.get('package_height_cm') is not None:
            shipment.package_height_cm = max(Decimal('1.00'), Decimal(str(overrides['package_height_cm'])).quantize(Decimal('0.01')))
        if overrides.get('courier_id') is not None:
            shipment.courier_id = str(overrides['courier_id']).strip()
        if overrides.get('courier_name') is not None:
            shipment.courier_name = str(overrides['courier_name']).strip()

        shipment.delivery_status = DeliveryShipment.STATUS_BOOKING_IN_PROGRESS
        shipment.last_error = ''
        shipment.save()

        DeliveryAuditLog.record(
            shipment=shipment,
            action='booking_retried',
            actor=staff_member,
            ip_address=ip_address,
            notes="Employee initiated booking retry.",
        )

    return _execute_provider_booking(shipment_id, staff_member, auto_manifest=auto_manifest, ip_address=ip_address)


def reject_or_cancel_shipment(
    shipment_id: int,
    staff_member,
    reason: str = "",
    ip_address: str = "",
) -> DeliveryShipment:
    """
    Rejects an unapproved order OR cancels an approved pre-pickup shipment with NimbusPost,
    then restores deducted inventory stock.
    """
    shipment = DeliveryShipment.objects.select_related('website_order').get(pk=shipment_id)
    if shipment.delivery_status in (
        DeliveryShipment.STATUS_PICKED_UP,
        DeliveryShipment.STATUS_IN_TRANSIT,
        DeliveryShipment.STATUS_OUT_FOR_DELIVERY,
        DeliveryShipment.STATUS_DELIVERED,
    ):
        raise ValidationError("Cannot cancel a shipment that has already been picked up or delivered.")

    if shipment.awb_number and shipment.delivery_status in (
        DeliveryShipment.STATUS_BOOKED,
        DeliveryShipment.STATUS_MANIFESTED,
        DeliveryShipment.STATUS_PICKUP_SCHEDULED,
    ):
        provider = get_delivery_provider()
        provider.cancel_shipment(shipment.awb_number)

    with transaction.atomic():
        locked = DeliveryShipment.objects.select_for_update().select_related('website_order').get(pk=shipment_id)
        order = WebsiteOrder.objects.select_for_update().get(pk=locked.website_order_id)

        was_approved = locked.approval_status == DeliveryShipment.APPROVAL_APPROVED
        if not was_approved:
            locked.approval_status = DeliveryShipment.APPROVAL_REJECTED
        locked.delivery_status = DeliveryShipment.STATUS_CANCELLED
        if reason:
            locked.rejection_reason = reason.strip()
        locked.save()

        order.status = 'CANCELLED'
        order.save(update_fields=['status', 'updated_at'])

        restore_order_stock(order, staff_member=staff_member, reason_note=reason or 'Order cancelled')

        DeliveryTrackingEvent.objects.create(
            shipment=locked,
            source=DeliveryTrackingEvent.SOURCE_EMPLOYEE,
            status_code='CANCELLED',
            status_label='Cancelled by Store',
            remarks=reason or 'Order cancelled by store employee.',
        )
        DeliveryAuditLog.record(
            shipment=locked,
            action='cancelled' if was_approved else 'rejected',
            actor=staff_member,
            ip_address=ip_address,
            notes=reason or ('Booked shipment cancelled' if was_approved else 'Pending order rejected'),
        )
        return locked


def generate_shipment_manifest(shipment_id: int, staff_member, ip_address: str = "") -> DeliveryShipment:
    shipment = DeliveryShipment.objects.select_related('website_order').get(pk=shipment_id)
    if not shipment.can_print_receipt:
        raise ValidationError("Shipment must be approved and assigned an AWB before manifesting.")

    provider = get_delivery_provider()
    res = provider.generate_manifest([shipment.awb_number])

    with transaction.atomic():
        locked = DeliveryShipment.objects.select_for_update().get(pk=shipment_id)
        if res.get('manifest_url'):
            locked.manifest_url = str(res['manifest_url'])
        if locked.delivery_status == DeliveryShipment.STATUS_BOOKED:
            locked.delivery_status = DeliveryShipment.STATUS_MANIFESTED
        locked.save(update_fields=['manifest_url', 'delivery_status', 'updated_at'])

        DeliveryTrackingEvent.objects.create(
            shipment=locked,
            source=DeliveryTrackingEvent.SOURCE_EMPLOYEE,
            status_code='MANIFESTED',
            status_label='Manifested for Pickup',
            remarks=f"Manifest generated by {staff_member.name} ({staff_member.staff_id}).",
        )
        DeliveryAuditLog.record(
            shipment=locked,
            action='manifested',
            actor=staff_member,
            ip_address=ip_address,
            notes=f"Manifest generated for AWB {locked.awb_number}.",
        )
        return locked


def _apply_courier_status_update(
    shipment: DeliveryShipment,
    raw_status: str,
    source: str,
    location: str = "",
    remarks: str = "",
    event_time=None,
    etd: str = "",
    raw_payload: Optional[dict] = None,
) -> bool:
    clean_status = str(raw_status or '').strip().lower().replace('_', ' ').replace('-', ' ')
    mapped = NIMBUS_STATUS_MAP.get(clean_status)
    if not mapped:
        # Partial substring fallback for varied courier status wording
        for key, val in NIMBUS_STATUS_MAP.items():
            if key in clean_status:
                mapped = val
                break

    ts = event_time or timezone.now()
    status_code = mapped[0] if mapped else clean_status.upper().replace(' ', '_')[:64] or 'STATUS_UPDATE'
    status_label = mapped[2] if mapped else (raw_status or 'Status Update')[:150]
    idem_raw = f"{shipment.awb_number}:{status_code}:{ts.isoformat() if hasattr(ts, 'isoformat') else ts}:{location}"
    idem_key = hashlib.sha256(idem_raw.encode('utf-8')).hexdigest()

    if DeliveryTrackingEvent.objects.filter(idempotency_key=idem_key).exists():
        return False

    with transaction.atomic():
        locked = DeliveryShipment.objects.select_for_update().select_related('website_order').get(pk=shipment.pk)
        DeliveryTrackingEvent.objects.create(
            shipment=locked,
            source=source,
            status_code=status_code,
            status_label=status_label,
            location=str(location or '')[:200],
            remarks=str(remarks or '')[:500],
            event_time=ts if hasattr(ts, 'tzinfo') else timezone.now(),
            idempotency_key=idem_key,
            raw_payload=raw_payload or {},
        )
        if mapped:
            new_deliv_status, new_order_status, _ = mapped
            locked.delivery_status = new_deliv_status
            if etd:
                locked.etd = str(etd)[:100]
            locked.save(update_fields=['delivery_status', 'etd', 'updated_at'])

            order = WebsiteOrder.objects.select_for_update().get(pk=locked.website_order_id)
            if order.status != new_order_status:
                order.status = new_order_status
                order.save(update_fields=['status', 'updated_at'])

            if new_deliv_status == DeliveryShipment.STATUS_RTO_DELIVERED:
                restore_order_stock(order, staff_member=None, reason_note=f"RTO delivered ({locked.awb_number})")

        DeliveryAuditLog.record(
            shipment=locked,
            action='webhook_updated' if source == DeliveryTrackingEvent.SOURCE_WEBHOOK else 'poll_updated',
            actor=None,
            notes=f"Courier status update: {status_label} ({location or 'N/A'})",
            metadata={'status_code': status_code, 'raw_status': raw_status},
        )
    return True


def verify_nimbuspost_webhook_signature(raw_body: bytes, headers: Dict[str, str]) -> bool:
    cfg = load_delivery_settings()
    secret = cfg.get('webhook_secret')
    if not secret:
        return cfg['provider_mode'] == 'mock'

    sig_header = (
        headers.get('X-Nimbus-Signature')
        or headers.get('X-Nimbus-Hmac-SHA256')
        or headers.get('X-Signature')
        or headers.get('X-Hub-Signature-256')
        or ''
    ).strip()
    if not sig_header:
        return False

    if sig_header.startswith('sha256='):
        sig_header = sig_header.split('=', 1)[1].strip()

    expected = hmac.new(secret.encode('utf-8'), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.lower(), sig_header.lower())


def process_nimbuspost_webhook(payload: Dict[str, Any]) -> Dict[str, Any]:
    data = payload.get('data') if isinstance(payload.get('data'), dict) else payload
    awb = str(data.get('awb_number') or data.get('awb') or '').strip()
    order_number = str(data.get('order_number') or data.get('order_id') or '').strip()
    current_status = str(data.get('current_status') or data.get('status') or data.get('status_code') or '').strip()
    etd = str(data.get('etd') or data.get('edd') or '').strip()

    shipment = None
    if awb:
        shipment = DeliveryShipment.objects.filter(awb_number=awb).select_related('website_order').first()
    if not shipment and order_number:
        shipment = DeliveryShipment.objects.filter(website_order__order_number=order_number).select_related('website_order').first()

    if not shipment:
        return {'processed': False, 'reason': 'shipment_not_found'}

    scans = data.get('scans') or data.get('history') or []
    location = str(data.get('location') or '')
    remarks = str(data.get('message') or data.get('activity') or '')
    if scans and isinstance(scans, list) and isinstance(scans[-1], dict):
        latest_scan = scans[-1]
        location = str(latest_scan.get('location') or location)
        remarks = str(latest_scan.get('activity') or latest_scan.get('message') or remarks)

    applied = _apply_courier_status_update(
        shipment=shipment,
        raw_status=current_status,
        source=DeliveryTrackingEvent.SOURCE_WEBHOOK,
        location=location,
        remarks=remarks,
        etd=etd,
        raw_payload=payload,
    )
    return {'processed': True, 'applied': applied, 'shipment_id': shipment.id}


def sync_shipment_tracking(shipment_id: int) -> DeliveryShipment:
    shipment = DeliveryShipment.objects.select_related('website_order').get(pk=shipment_id)
    if not shipment.awb_number:
        raise ValidationError("Shipment does not have an AWB number yet.")

    provider = get_delivery_provider()
    res = provider.track_shipment(shipment.awb_number)
    if res.get('current_status'):
        _apply_courier_status_update(
            shipment=shipment,
            raw_status=res['current_status'],
            source=DeliveryTrackingEvent.SOURCE_POLL,
            etd=res.get('etd') or '',
            raw_payload=res.get('raw') or {},
        )
    return DeliveryShipment.objects.select_related('website_order', 'warehouse').get(pk=shipment_id)
