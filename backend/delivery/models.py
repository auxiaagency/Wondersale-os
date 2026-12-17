from decimal import Decimal
import os
from django.db import models, transaction
from django.utils import timezone


class PickupWarehouse(models.Model):
    """
    Maps a physical Wondersale Store branch to a registered NimbusPost Pickup Warehouse.
    NimbusPost requires `pickup.warehouse_name` to match a registered warehouse exactly.
    """
    store = models.OneToOneField(
        'inventory.Store',
        on_delete=models.CASCADE,
        related_name='delivery_warehouse',
    )
    nimbus_warehouse_name = models.CharField(
        max_length=150,
        help_text="Exact warehouse name registered in the NimbusPost Seller Panel.",
    )
    contact_name = models.CharField(max_length=150, blank=True, default="")
    contact_phone = models.CharField(max_length=30, blank=True, default="")
    pickup_address = models.TextField(blank=True, default="")
    pickup_city = models.CharField(max_length=100, blank=True, default="Bhopal")
    pickup_state = models.CharField(max_length=100, blank=True, default="Madhya Pradesh")
    pickup_pincode = models.CharField(max_length=20, blank=True, default="462001")

    rto_address = models.TextField(blank=True, default="")
    rto_city = models.CharField(max_length=100, blank=True, default="")
    rto_state = models.CharField(max_length=100, blank=True, default="")
    rto_pincode = models.CharField(max_length=20, blank=True, default="")

    default_tare_grams = models.PositiveIntegerField(
        default=50,
        help_text="Packaging box/polybag tare weight added to item weight (grams).",
    )
    default_length_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('20.00'))
    default_breadth_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('15.00'))
    default_height_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('10.00'))

    is_default_online_hub = models.BooleanField(default=True, db_index=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-is_default_online_hub', 'store__name']
        verbose_name = 'Pickup Warehouse'
        verbose_name_plural = 'Pickup Warehouses'

    def __str__(self):
        return f"{self.nimbus_warehouse_name} ({self.store.name})"

    @classmethod
    def get_default_hub(cls, store=None):
        """
        Resolves the active PickupWarehouse for a given Store or the default online hub.
        Auto-provisions a warehouse record from the Store if none exists yet.
        """
        from staff.services.auth import ensure_default_store

        if store is not None:
            hub = cls.objects.filter(store=store).first()
            if hub:
                return hub
        else:
            hub = cls.objects.filter(is_active=True, is_default_online_hub=True).select_related('store').first()
            if hub:
                return hub
            hub = cls.objects.filter(is_active=True).select_related('store').first()
            if hub:
                return hub
            store = ensure_default_store()

        default_wh_name = (
            os.getenv('NIMBUSPOST_DEFAULT_WAREHOUSE_NAME')
            or getattr(store, 'name', '')
            or 'Bhopal Plaza'
        )
        default_tare = int(os.getenv('NIMBUSPOST_DEFAULT_TARE_GRAMS', 50) or 50)

        with transaction.atomic():
            hub, _ = cls.objects.get_or_create(
                store=store,
                defaults={
                    'nimbus_warehouse_name': default_wh_name,
                    'contact_name': store.name,
                    'contact_phone': store.phone or '9755004996',
                    'pickup_address': store.address or 'Bhopal Plaza, Hamidiya Road',
                    'pickup_city': store.city or 'Bhopal',
                    'pickup_state': store.state or 'Madhya Pradesh',
                    'pickup_pincode': store.pincode or '462001',
                    'rto_address': store.address or 'Bhopal Plaza, Hamidiya Road',
                    'rto_city': store.city or 'Bhopal',
                    'rto_state': store.state or 'Madhya Pradesh',
                    'rto_pincode': store.pincode or '462001',
                    'default_tare_grams': max(0, default_tare),
                    'is_default_online_hub': True,
                    'is_active': True,
                },
            )
        return hub


class NimbusAuthToken(models.Model):
    """
    Database-backed NimbusPost Bearer JWT cache shared safely across Gunicorn workers.
    """
    provider_email = models.CharField(max_length=255, unique=True, db_index=True)
    token = models.TextField()
    expires_at = models.DateTimeField(db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'NimbusPost Auth Token'
        verbose_name_plural = 'NimbusPost Auth Tokens'

    def is_valid(self) -> bool:
        return bool(self.token) and self.expires_at > timezone.now()


class DeliveryShipment(models.Model):
    """
    Logistics & fulfillment record for a WebsiteOrder.
    Enforces strict employee approval before calling NimbusPost booking APIs.
    Until approved & booked, customer-facing APIs report 'PROCESSING'.
    """
    APPROVAL_PENDING = 'PENDING_APPROVAL'
    APPROVAL_APPROVED = 'APPROVED'
    APPROVAL_REJECTED = 'REJECTED'
    APPROVAL_CHOICES = [
        (APPROVAL_PENDING, 'Pending Employee Approval'),
        (APPROVAL_APPROVED, 'Approved by Employee'),
        (APPROVAL_REJECTED, 'Rejected / Cancelled'),
    ]

    STATUS_AWAITING_APPROVAL = 'AWAITING_APPROVAL'
    STATUS_BOOKING_IN_PROGRESS = 'BOOKING_IN_PROGRESS'
    STATUS_BOOKING_FAILED = 'BOOKING_FAILED'
    STATUS_BOOKED = 'BOOKED'
    STATUS_MANIFESTED = 'MANIFESTED'
    STATUS_PICKUP_SCHEDULED = 'PICKUP_SCHEDULED'
    STATUS_PICKED_UP = 'PICKED_UP'
    STATUS_IN_TRANSIT = 'IN_TRANSIT'
    STATUS_OUT_FOR_DELIVERY = 'OUT_FOR_DELIVERY'
    STATUS_DELIVERED = 'DELIVERED'
    STATUS_NDR = 'NDR'
    STATUS_RTO_INITIATED = 'RTO_INITIATED'
    STATUS_RTO_DELIVERED = 'RTO_DELIVERED'
    STATUS_CANCELLED = 'CANCELLED'

    DELIVERY_STATUS_CHOICES = [
        (STATUS_AWAITING_APPROVAL, 'Awaiting Employee Approval'),
        (STATUS_BOOKING_IN_PROGRESS, 'Booking In Progress'),
        (STATUS_BOOKING_FAILED, 'Booking Failed (Needs Retry)'),
        (STATUS_BOOKED, 'Booked (AWB Assigned)'),
        (STATUS_MANIFESTED, 'Manifested'),
        (STATUS_PICKUP_SCHEDULED, 'Pickup Scheduled'),
        (STATUS_PICKED_UP, 'Picked Up'),
        (STATUS_IN_TRANSIT, 'In Transit'),
        (STATUS_OUT_FOR_DELIVERY, 'Out for Delivery'),
        (STATUS_DELIVERED, 'Delivered'),
        (STATUS_NDR, 'NDR / Undelivered Attempt'),
        (STATUS_RTO_INITIATED, 'RTO Initiated'),
        (STATUS_RTO_DELIVERED, 'RTO Delivered to Store'),
        (STATUS_CANCELLED, 'Cancelled'),
    ]

    PAYMENT_PREPAID = 'PREPAID'
    PAYMENT_COD = 'COD'
    PAYMENT_TYPE_CHOICES = [
        (PAYMENT_PREPAID, 'Prepaid'),
        (PAYMENT_COD, 'Cash on Delivery (COD)'),
    ]

    PROVIDER_MOCK = 'mock'
    PROVIDER_NIMBUSPOST = 'nimbuspost'
    PROVIDER_CHOICES = [
        (PROVIDER_MOCK, 'Mock / Sandbox'),
        (PROVIDER_NIMBUSPOST, 'NimbusPost API v1'),
    ]

    website_order = models.OneToOneField(
        'website.WebsiteOrder',
        on_delete=models.CASCADE,
        related_name='delivery_shipment',
    )
    warehouse = models.ForeignKey(
        PickupWarehouse,
        on_delete=models.PROTECT,
        related_name='shipments',
    )
    receipt_number = models.CharField(
        max_length=32,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
        help_text="Internal store delivery receipt sequence number (e.g. DLV-000001), issued on approval.",
    )

    # Approval Gate
    approval_status = models.CharField(
        max_length=24,
        choices=APPROVAL_CHOICES,
        default=APPROVAL_PENDING,
        db_index=True,
    )
    approved_by = models.ForeignKey(
        'staff.StaffMember',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='approved_delivery_shipments',
    )
    approved_by_name = models.CharField(max_length=255, blank=True, default="")
    approved_by_staff_id = models.CharField(max_length=64, blank=True, default="")
    approved_at = models.DateTimeField(null=True, blank=True)
    rejection_reason = models.TextField(blank=True, default="")

    # Delivery State
    delivery_status = models.CharField(
        max_length=30,
        choices=DELIVERY_STATUS_CHOICES,
        default=STATUS_AWAITING_APPROVAL,
        db_index=True,
    )

    # Package Metrics (computed at order creation, editable by employee prior to booking)
    package_weight_grams = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('500.00'))
    package_length_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('20.00'))
    package_breadth_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('15.00'))
    package_height_cm = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('10.00'))

    # Financials
    payment_type = models.CharField(max_length=16, choices=PAYMENT_TYPE_CHOICES, default=PAYMENT_COD)
    declared_value = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    cod_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    customer_shipping_fee = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('0.00'))
    courier_freight_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Actual courier charge returned by NimbusPost.",
    )

    # NimbusPost / Courier Fields
    provider_mode = models.CharField(max_length=24, choices=PROVIDER_CHOICES, default=PROVIDER_MOCK)
    nimbus_order_id = models.CharField(max_length=100, blank=True, default="", db_index=True)
    nimbus_shipment_id = models.CharField(max_length=100, blank=True, default="", db_index=True)
    awb_number = models.CharField(max_length=100, blank=True, default="", db_index=True)
    courier_id = models.CharField(max_length=64, blank=True, default="")
    courier_name = models.CharField(max_length=120, blank=True, default="")
    routing_code = models.CharField(max_length=64, blank=True, default="")
    service_type = models.CharField(max_length=64, blank=True, default="Surface")
    label_url = models.TextField(blank=True, default="")
    manifest_url = models.TextField(blank=True, default="")
    etd = models.CharField(max_length=100, blank=True, default="")
    pickup_scheduled_at = models.DateTimeField(null=True, blank=True)
    last_error = models.TextField(blank=True, default="")
    raw_booking_response = models.JSONField(default=dict, blank=True)

    # 4x6 Store Receipt Print Audit
    receipt_printed_count = models.PositiveIntegerField(default=0)
    first_printed_at = models.DateTimeField(null=True, blank=True)
    last_printed_at = models.DateTimeField(null=True, blank=True)
    last_printed_by = models.ForeignKey(
        'staff.StaffMember',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='printed_delivery_receipts',
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']
        verbose_name = 'Delivery Shipment'
        verbose_name_plural = 'Delivery Shipments'

    def __str__(self):
        return f"Shipment for #{self.website_order.order_number} [{self.approval_status} / {self.delivery_status}]"

    @property
    def is_approved(self) -> bool:
        return self.approval_status == self.APPROVAL_APPROVED

    @property
    def is_booked_with_courier(self) -> bool:
        return self.is_approved and self.delivery_status in {
            self.STATUS_BOOKED,
            self.STATUS_MANIFESTED,
            self.STATUS_PICKUP_SCHEDULED,
            self.STATUS_PICKED_UP,
            self.STATUS_IN_TRANSIT,
            self.STATUS_OUT_FOR_DELIVERY,
            self.STATUS_DELIVERED,
            self.STATUS_NDR,
            self.STATUS_RTO_INITIATED,
            self.STATUS_RTO_DELIVERED,
        }

    @property
    def can_print_receipt(self) -> bool:
        return (
            self.approval_status == self.APPROVAL_APPROVED
            and self.delivery_status != self.STATUS_CANCELLED
            and bool(self.receipt_number)
            and bool(self.awb_number)
        )

    def get_customer_visible_state(self) -> dict:
        """
        Enforces strict customer masking:
        Until an employee approves AND courier booking succeeds, the customer ALWAYS sees 'PROCESSING'.
        """
        if self.approval_status == self.APPROVAL_REJECTED or self.delivery_status == self.STATUS_CANCELLED:
            return {
                'customer_status': 'CANCELLED',
                'customer_status_label': 'Cancelled',
                'customer_status_message': 'This order has been cancelled.',
                'awb_number': None,
                'courier_name': None,
                'etd': None,
                'is_approved': False,
            }

        if not self.is_booked_with_courier:
            return {
                'customer_status': 'PROCESSING',
                'customer_status_label': 'Processing',
                'customer_status_message': 'Your order is being processed by our store team before dispatch.',
                'awb_number': None,
                'courier_name': None,
                'etd': None,
                'is_approved': False,
            }

        status_map = {
            self.STATUS_BOOKED: ('CONFIRMED', 'Approved & Ready to Pack', 'Your order has been approved and courier pickup is being arranged.'),
            self.STATUS_MANIFESTED: ('CONFIRMED', 'Packed & Manifested', 'Your order is packed at our store and scheduled for courier pickup.'),
            self.STATUS_PICKUP_SCHEDULED: ('CONFIRMED', 'Pickup Scheduled', 'Your shipment is packed and awaiting courier pickup.'),
            self.STATUS_PICKED_UP: ('SHIPPED', 'Picked Up by Courier', 'Your parcel has been handed over to our delivery partner.'),
            self.STATUS_IN_TRANSIT: ('SHIPPED', 'In Transit', 'Your parcel is on the way to your delivery city.'),
            self.STATUS_NDR: ('SHIPPED', 'Delivery Attempted', 'Courier attempted delivery and will re-attempt shortly.'),
            self.STATUS_OUT_FOR_DELIVERY: ('OUT_FOR_DELIVERY', 'Out for Delivery', 'Your order is out for delivery today.'),
            self.STATUS_DELIVERED: ('DELIVERED', 'Delivered', 'Your order has been delivered.'),
            self.STATUS_RTO_INITIATED: ('RTO', 'Returning to Store', 'Shipment is being returned to the store.'),
            self.STATUS_RTO_DELIVERED: ('CANCELLED', 'Returned to Store', 'Shipment was returned to the store.'),
        }
        code, label, msg = status_map.get(
            self.delivery_status,
            ('PROCESSING', 'Processing', 'Your order is being processed by our store team.'),
        )
        return {
            'customer_status': code,
            'customer_status_label': label,
            'customer_status_message': msg,
            'awb_number': self.awb_number or None,
            'courier_name': self.courier_name or None,
            'etd': self.etd or None,
            'is_approved': True,
        }


class DeliveryTrackingEvent(models.Model):
    """
    Timeline of delivery events from employee actions, NimbusPost webhooks, or polling.
    """
    SOURCE_SYSTEM = 'system'
    SOURCE_EMPLOYEE = 'employee'
    SOURCE_WEBHOOK = 'webhook'
    SOURCE_POLL = 'api_poll'
    SOURCE_CHOICES = [
        (SOURCE_SYSTEM, 'System'),
        (SOURCE_EMPLOYEE, 'Employee Action'),
        (SOURCE_WEBHOOK, 'NimbusPost Webhook'),
        (SOURCE_POLL, 'NimbusPost API Poll'),
    ]

    shipment = models.ForeignKey(
        DeliveryShipment,
        on_delete=models.CASCADE,
        related_name='tracking_events',
    )
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES, default=SOURCE_SYSTEM)
    status_code = models.CharField(max_length=64, db_index=True)
    status_label = models.CharField(max_length=150)
    location = models.CharField(max_length=200, blank=True, default="")
    remarks = models.TextField(blank=True, default="")
    event_time = models.DateTimeField(default=timezone.now, db_index=True)
    idempotency_key = models.CharField(max_length=128, unique=True, null=True, blank=True)
    raw_payload = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-event_time', '-id']
        verbose_name = 'Delivery Tracking Event'
        verbose_name_plural = 'Delivery Tracking Events'

    def __str__(self):
        return f"{self.shipment.website_order.order_number} -> {self.status_code} ({self.event_time})"


class DeliveryAuditLog(models.Model):
    """
    Strictly append-only audit log for delivery approvals, bookings, cancellations, and receipt prints.
    Cannot be modified or deleted once created.
    """
    shipment = models.ForeignKey(
        DeliveryShipment,
        on_delete=models.CASCADE,
        related_name='audit_logs',
    )
    action = models.CharField(max_length=64, db_index=True)
    actor = models.ForeignKey(
        'staff.StaffMember',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='delivery_audit_logs',
    )
    actor_staff_id = models.CharField(max_length=64, blank=True, default="")
    actor_name = models.CharField(max_length=255, blank=True, default="")
    actor_role = models.CharField(max_length=100, blank=True, default="")
    ip_address = models.CharField(max_length=64, blank=True, default="")
    notes = models.TextField(blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'Delivery Audit Log'
        verbose_name_plural = 'Delivery Audit Logs'

    def save(self, *args, **kwargs):
        if self.pk and DeliveryAuditLog.objects.filter(pk=self.pk).exists():
            raise PermissionError("DeliveryAuditLog is strictly append-only and cannot be modified.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise PermissionError("DeliveryAuditLog is strictly append-only and cannot be deleted.")

    @classmethod
    def record(cls, shipment, action: str, actor=None, ip_address: str = "", notes: str = "", metadata: dict = None):
        actor_staff_id = ""
        actor_name = "System"
        actor_role = "System"
        if actor is not None:
            actor_staff_id = getattr(actor, 'staff_id', '') or ''
            actor_name = getattr(actor, 'name', '') or str(actor)
            role_obj = getattr(actor, 'role', None)
            actor_role = getattr(role_obj, 'name', '') if role_obj else ''
        return cls.objects.create(
            shipment=shipment,
            action=action,
            actor=actor if hasattr(actor, 'pk') else None,
            actor_staff_id=actor_staff_id,
            actor_name=actor_name,
            actor_role=actor_role,
            ip_address=(ip_address or '')[:64],
            notes=notes or '',
            metadata=metadata or {},
        )
